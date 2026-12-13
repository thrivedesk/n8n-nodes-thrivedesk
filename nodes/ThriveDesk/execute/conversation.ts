import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import type { NodeApiError } from 'n8n-workflow';

import { thriveDeskApiRequest } from '../GenericFunctions';
import { buildSearchQuery, toEmailList } from '../descriptions/ConversationDescription';
import { simplifyItem } from '../descriptions/shared';

type Handler = (this: IExecuteFunctions, i: number) => Promise<IDataObject[]>;

function conversationId(ctx: IExecuteFunctions, i: number): string {
	return ctx.getNodeParameter('conversationId', i, '', { extractValue: true }) as string;
}

const addNote: Handler = async function (i) {
	const message = this.getNodeParameter('message', i) as string;
	const res = await thriveDeskApiRequest.call(
		this,
		'POST',
		`/conversation/${conversationId(this, i)}/note`,
		{ message },
	);
	return [res];
};

const addTag: Handler = async function (i) {
	const tag = this.getNodeParameter('tag', i) as string;
	const res = await thriveDeskApiRequest.call(
		this,
		'POST',
		`/conversation/${conversationId(this, i)}/tags`,
		{ tag },
	);
	return [res];
};

const removeTag: Handler = async function (i) {
	const tag = this.getNodeParameter('tag', i) as string;
	const res = await thriveDeskApiRequest.call(
		this,
		'DELETE',
		`/conversation/${conversationId(this, i)}/tags`,
		{ tag },
	);
	return [res];
};

const update: Handler = async function (i) {
	const fields = this.getNodeParameter('updateFields', i, {}) as IDataObject;
	const body: IDataObject = {};
	if (fields.assigneeId) body.assign_to = fields.assigneeId;
	if (fields.status) body.status = fields.status;
	if (fields.subject) body.subject = fields.subject;
	const res = await thriveDeskApiRequest.call(
		this,
		'PATCH',
		`/conversation/${conversationId(this, i)}`,
		body,
	);
	return [res];
};

// POST /inboxes/{id}/conversations validates `to` / `subject` / `message` / `status`
// as required and reads contact details from a nested `contact` object.
const create: Handler = async function (i) {
	const inboxId = this.getNodeParameter('inboxId', i) as string;
	const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;

	const body: IDataObject = {
		to: this.getNodeParameter('to', i) as string,
		subject: this.getNodeParameter('subject', i) as string,
		message: this.getNodeParameter('message', i) as string,
		status: this.getNodeParameter('status', i) as string,
		is_draft: false,
	};
	if (extra.agent) body.agent = extra.agent;
	const tags = extra.tags as string[] | undefined;
	if (Array.isArray(tags) && tags.length > 0) body.tags = tags;
	const cc = toEmailList(extra.cc);
	if (cc) body.cc = cc;
	const bcc = toEmailList(extra.bcc);
	if (bcc) body.bcc = bcc;
	if (extra.contactName) body.contact = { name: extra.contactName };

	const res = await thriveDeskApiRequest.call(
		this,
		'POST',
		`/inboxes/${inboxId}/conversations`,
		body,
	);
	return [res];
};

// GET /conversation/{id} answers { conversation: {...}, events: [...] } — there is
// no `data` envelope. Flatten the conversation and keep the thread under `events`,
// which Simplify (on by default) then strips.
const get: Handler = async function (i) {
	const simplify = this.getNodeParameter('simplify', i, true) as boolean;
	const body = await thriveDeskApiRequest.call(
		this,
		'GET',
		`/conversation/${conversationId(this, i)}`,
	);
	const conversation = (body.conversation ?? body.data ?? body) as IDataObject;
	const json = body.events ? { ...conversation, events: body.events } : conversation;
	return [simplifyItem(json, simplify)];
};

// POST /search answers { success, data: { conversations: <laravel paginator> } }.
const getAll: Handler = async function (i) {
	const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
	const simplify = this.getNodeParameter('simplify', i, true) as boolean;
	const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
	const options = this.getNodeParameter('options', i, {}) as IDataObject;
	const sort = (options.sort as string | undefined) ?? 'newest';
	const body: IDataObject = { q: buildSearchQuery(filters) };

	const rows: IDataObject[] = [];
	let page = 1;
	let lastPage = 1;
	let limit = 0;
	const qs: IDataObject = { sort };
	if (!returnAll) {
		limit = this.getNodeParameter('limit', i, 50) as number;
		qs['per-page'] = limit;
	}

	do {
		const res = await thriveDeskApiRequest.call(this, 'POST', '/search', body, {
			...qs,
			...(returnAll ? { page } : {}),
		});
		const conversations = ((res.data as IDataObject | undefined)?.conversations ??
			{}) as IDataObject;
		rows.push(...((conversations.data ?? []) as IDataObject[]));
		lastPage = Number(conversations.last_page ?? page);
		page += 1;
	} while (returnAll && page <= lastPage);

	const out = returnAll ? rows : rows.slice(0, limit);
	return out.map((row) => simplifyItem(row, simplify));
};

// Sending a reply is two calls (mirrors the Make `sendReply` module): POST
// .../draft stages the message body, then POST .../reply sends that draft along
// with the status/assignee. The staged draft cannot be rolled back when the send
// is refused (the delete route is first-party only), so the error says so.
const reply: Handler = async function (i) {
	const id = conversationId(this, i);
	const extra = this.getNodeParameter('replyAdditionalFields', i, {}) as IDataObject;
	const cc = toEmailList(extra.cc);
	const bcc = toEmailList(extra.bcc);

	const draftBody: IDataObject = { message: this.getNodeParameter('message', i) as string };
	if (cc) draftBody.cc = cc;
	if (bcc) draftBody.bcc = bcc;
	const draft = await thriveDeskApiRequest.call(this, 'POST', `/conversation/${id}/draft`, draftBody);
	const draftId = (draft.draft_id ?? (draft.data as IDataObject | undefined)?.draft_id) as
		| string
		| undefined;

	const body: IDataObject = { status: this.getNodeParameter('status', i) as string };
	if (draftId) body.draft_id = draftId;
	if (extra.assigneeId) body.assign_to = extra.assigneeId;
	if (cc) body.cc = cc;
	if (bcc) body.bcc = bcc;

	try {
		return [await thriveDeskApiRequest.call(this, 'POST', `/conversation/${id}/reply`, body)];
	} catch (error) {
		const apiError = error as NodeApiError;
		apiError.description = [
			apiError.description,
			'ThriveDesk refused the send. The message is still saved as a draft on the conversation — open it in ThriveDesk to send or discard it.',
		]
			.filter(Boolean)
			.join(' ');
		throw apiError;
	}
};

export const conversationHandlers: Record<string, Handler> = {
	addNote,
	addTags: addTag,
	removeTags: removeTag,
	update,
	create,
	get,
	getAll,
	reply,
};
