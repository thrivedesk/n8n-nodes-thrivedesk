import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';

import { thriveDeskApiRequest } from '../GenericFunctions';
import { simplifyItem } from '../descriptions/shared';

type Handler = (this: IExecuteFunctions, i: number) => Promise<IDataObject[]>;

function contactId(ctx: IExecuteFunctions, i: number): string {
	return ctx.getNodeParameter('contactId', i, '', { extractValue: true }) as string;
}

/** Only fields that are actually set are sent. */
function definedFields(fields: IDataObject): IDataObject {
	const out: IDataObject = {};
	for (const [key, value] of Object.entries(fields)) {
		if (value !== undefined && value !== '') out[key] = value;
	}
	return out;
}

const create: Handler = async function (i) {
	const email = (this.getNodeParameter('email', i) as string).trim();
	return [await thriveDeskApiRequest.call(this, 'POST', '/contacts', { email })];
};

const update: Handler = async function (i) {
	const fields = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	return [
		await thriveDeskApiRequest.call(
			this,
			'PATCH',
			`/contacts/${contactId(this, i)}`,
			definedFields(fields),
		),
	];
};

/**
 * "Create or Update" against an API with no upsert route.
 *
 * POST /contacts rejects a duplicate email (unique rule) and only ever persists
 * `email` — everything else is dropped by the controller. So: look the contact up
 * by email, create it first when missing, then PATCH to write the fields.
 */
const upsert: Handler = async function (i) {
	const email = (this.getNodeParameter('email', i) as string).trim();
	const fields = this.getNodeParameter('additionalFields', i, {}) as IDataObject;

	const found = await thriveDeskApiRequest.call(
		this,
		'GET',
		'/contacts',
		{},
		{ q: email, with_orphan: true, per_page: 100 },
	);
	const rows = (found.data ?? []) as IDataObject[];
	let contact = rows.find((c) => String(c.email ?? '').toLowerCase() === email.toLowerCase());

	if (!contact) {
		const created = await thriveDeskApiRequest.call(this, 'POST', '/contacts', { email });
		contact = (created.contact ?? created.data ?? created) as IDataObject;
	}

	return [
		await thriveDeskApiRequest.call(this, 'PATCH', `/contacts/${contact.id as string}`, {
			...definedFields(fields),
			email,
		}),
	];
};

const get: Handler = async function (i) {
	const simplify = this.getNodeParameter('simplify', i, true) as boolean;
	const res = await thriveDeskApiRequest.call(this, 'GET', `/contacts/${contactId(this, i)}`);
	return [simplifyItem((res.data ?? {}) as IDataObject, simplify)];
};

const getAll: Handler = async function (i) {
	const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
	const simplify = this.getNodeParameter('simplify', i, true) as boolean;
	const filters = this.getNodeParameter('filters', i, {}) as IDataObject;

	// with_orphan mirrors Zapier's Find Contact: without it, contacts that
	// have no conversation in the caller's inboxes are invisible.
	const qs: IDataObject = { with_orphan: true };
	if (filters.inbox) qs.inbox = filters.inbox;
	if (filters.q) qs.q = filters.q;
	let limit = 0;
	if (!returnAll) {
		limit = this.getNodeParameter('limit', i, 50) as number;
		qs.per_page = limit;
	}

	const rows: IDataObject[] = [];
	let page = 1;
	let lastPage = 1;
	do {
		const res = await thriveDeskApiRequest.call(
			this,
			'GET',
			'/contacts',
			{},
			returnAll ? { ...qs, page } : qs,
		);
		rows.push(...((res.data ?? []) as IDataObject[]));
		lastPage = Number((res.meta as IDataObject | undefined)?.last_page ?? page);
		page += 1;
	} while (returnAll && page <= lastPage);

	const out = returnAll ? rows : rows.slice(0, limit);
	return out.map((row) => simplifyItem(row, simplify));
};

export const contactHandlers: Record<string, Handler> = {
	create,
	upsert,
	update,
	get,
	getAll,
};
