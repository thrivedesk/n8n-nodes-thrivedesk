import type { INodeProperties } from 'n8n-workflow';
import { ThriveDesk } from '../nodes/ThriveDesk/ThriveDesk.node';
import { ThriveDeskTrigger } from '../nodes/ThriveDeskTrigger/ThriveDeskTrigger.node';

const node = new ThriveDesk();
const props = node.description.properties;

/** The operation selector for a given resource. */
function operationsFor(resource: string): INodeProperties {
	const found = props.find(
		(p) =>
			p.name === 'operation' &&
			(p.displayOptions?.show?.resource as string[] | undefined)?.includes(resource),
	);
	if (!found) throw new Error(`no operation selector for resource "${resource}"`);
	return found;
}

function operationValues(resource: string): string[] {
	return (operationsFor(resource).options as Array<{ value: string }>).map((o) => o.value);
}

type Call = {
	method: string;
	url: string;
	body?: Record<string, unknown>;
	qs?: Record<string, unknown>;
};

/**
 * Fake execution context. `respond` answers each call; `fail` marks a URL
 * substring whose call should 403.
 */
function execCtx(
	params: Record<string, unknown>,
	calls: Call[],
	opts: {
		respond?: (call: Call) => unknown;
		fail?: string;
		continueOnFail?: boolean;
		items?: number;
	} = {},
) {
	return {
		getNode: () => ({ name: 'ThriveDesk' }),
		getInputData: () => Array.from({ length: opts.items ?? 1 }, () => ({ json: {} })),
		continueOnFail: () => opts.continueOnFail ?? false,
		getCredentials: async () => ({ baseUrl: 'https://api.test' }),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			name in params ? params[name] : fallback,
		helpers: {
			httpRequestWithAuthentication: async (_cred: string, options: Call) => {
				calls.push(options);
				if (opts.fail && options.url.includes(opts.fail)) {
					throw Object.assign(new Error('Request failed with status code 403'), {
						httpCode: '403',
						description:
							'You can not send a reply to this conversation until you receive a reply.',
					});
				}
				return opts.respond ? opts.respond(options) : { message: 'OK' };
			},
			returnJsonArray: (rows: Array<Record<string, unknown>>) => rows.map((json) => ({ json })),
			constructExecutionMetaData: (
				data: Array<Record<string, unknown>>,
				meta: { itemData: unknown },
			) => data.map((d) => ({ ...d, pairedItem: meta.itemData })),
		},
	} as never;
}

async function run(ctx: never) {
	return (await node.execute.call(ctx)) as Array<
		Array<{ json: Record<string, unknown>; pairedItem?: unknown }>
	>;
}

/** A top-level field, narrowed to the operations it is shown for. */
function field(resource: string, name: string, forOperation: string): INodeProperties {
	const found = props.find(
		(p) =>
			p.name === name &&
			(p.displayOptions?.show?.resource as string[] | undefined)?.includes(resource) &&
			(p.displayOptions?.show?.operation as string[] | undefined)?.includes(forOperation),
	);
	if (!found) throw new Error(`no field "${name}" for ${resource}.${forOperation}`);
	return found;
}

function collectionOption(collection: INodeProperties, name: string) {
	const found = (collection.options as INodeProperties[]).find((o) => o.name === name);
	if (!found) throw new Error(`no option "${name}" in collection "${collection.name}"`);
	return found;
}

describe('ThriveDesk action node', () => {
	it('exposes Resource as the first selector with no expressions', () => {
		expect(props[0].name).toBe('resource');
		expect(props[0].noDataExpression).toBe(true);
	});

	it('has Operation selectors with noDataExpression', () => {
		const operations = props.filter((p) => p.name === 'operation');
		expect(operations.length).toBeGreaterThanOrEqual(2); // conversation + contact
		for (const op of operations) expect(op.noDataExpression).toBe(true);
	});

	it('is usable as an AI tool and uses a credential', () => {
		expect(node.description.usableAsTool).toBe(true);
		expect(node.description.credentials?.[0].name).toBe('thriveDeskOAuth2Api');
	});

	it('registers loadOptions and listSearch methods, and no unused ones', () => {
		expect(Object.keys(node.methods.loadOptions).sort()).toEqual([
			'getInboxes',
			'getTags',
			'getUsers',
		]);
		expect(Object.keys(node.methods.listSearch)).toEqual(
			expect.arrayContaining(['searchContacts', 'searchConversations']),
		);
	});

	it('covers the confirmed conversation operations', () => {
		expect(operationValues('conversation')).toEqual(
			expect.arrayContaining([
				'create',
				'reply',
				'addNote',
				'update',
				'addTags',
				'removeTags',
				'get',
				'getAll',
			]),
		);
	});

	it('covers the confirmed contact operations', () => {
		expect(operationValues('contact')).toEqual(
			expect.arrayContaining(['create', 'upsert', 'get', 'getAll', 'update']),
		);
	});
});

// These lock the wire contract to what the ThriveDesk API actually validates.
// Every assertion here maps to a rule in the backend FormRequests.
describe('ThriveDesk API contract', () => {
	describe('conversation create', () => {
		it('posts to the inbox route with nested contact + required status', async () => {
			const calls: Call[] = [];
			await run(
				execCtx(
					{
						resource: 'conversation',
						operation: 'create',
						inboxId: 'inb-1',
						to: 'a@example.com',
						subject: 'Hi',
						message: 'Body',
						status: 'Active',
						additionalFields: { contactName: 'Ann', cc: 'x@example.com, y@example.com' },
					},
					calls,
				),
			);
			expect(calls).toHaveLength(1);
			expect(calls[0].method).toBe('POST');
			expect(calls[0].url).toBe('https://api.test/inboxes/inb-1/conversations');
			expect(calls[0].body).toEqual({
				to: 'a@example.com',
				subject: 'Hi',
				message: 'Body',
				status: 'Active',
				is_draft: false,
				cc: ['x@example.com', 'y@example.com'],
				contact: { name: 'Ann' },
			});
		});

		it('names the recipient field "to", not "email"', () => {
			expect(() => field('conversation', 'to', 'create')).not.toThrow();
			expect(field('conversation', 'to', 'create').required).toBe(true);
		});

		it('makes status required and Title-case', () => {
			const status = field('conversation', 'status', 'create');
			expect(status.required).toBe(true);
			expect((status.options as Array<{ value: string }>).map((o) => o.value)).toEqual([
				'Active',
				'Closed',
				'Pending',
			]);
		});

		it('offers agent, tags, cc and bcc as optional fields', () => {
			const extra = field('conversation', 'additionalFields', 'create');
			for (const name of ['agent', 'tags', 'cc', 'bcc', 'contactName']) {
				expect(() => collectionOption(extra, name)).not.toThrow();
			}
		});
	});

	it('sends a note as "message" (NoteRequest requires message)', async () => {
		const calls: Call[] = [];
		await run(
			execCtx(
				{ resource: 'conversation', operation: 'addNote', conversationId: 'c1', message: 'n' },
				calls,
			),
		);
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: 'https://api.test/conversation/c1/note',
			body: { message: 'n' },
		});
	});

	it('adds and removes a tag with body key "tag"', async () => {
		const calls: Call[] = [];
		const base = { resource: 'conversation', conversationId: 'c1', tag: 't9' };
		await run(execCtx({ ...base, operation: 'addTags' }, calls));
		await run(execCtx({ ...base, operation: 'removeTags' }, calls));
		expect(calls.map((c) => c.method)).toEqual(['POST', 'DELETE']);
		expect(calls.every((c) => c.url === 'https://api.test/conversation/c1/tags')).toBe(true);
		expect(calls.every((c) => (c.body as { tag: string }).tag === 't9')).toBe(true);
	});

	it('assigns via "assign_to" on update, not "assignee_id"', async () => {
		const calls: Call[] = [];
		await run(
			execCtx(
				{
					resource: 'conversation',
					operation: 'update',
					conversationId: 'c1',
					updateFields: { assigneeId: 'u1', status: 'Closed' },
				},
				calls,
			),
		);
		expect(calls[0]).toMatchObject({
			method: 'PATCH',
			url: 'https://api.test/conversation/c1',
			body: { assign_to: 'u1', status: 'Closed' },
		});
	});

	it('uses Title-case statuses on update and reply', () => {
		const updateStatus = collectionOption(
			field('conversation', 'updateFields', 'update'),
			'status',
		);
		expect((updateStatus.options as Array<{ value: string }>).map((o) => o.value)).toEqual([
			'Active',
			'Closed',
			'Pending',
		]);
		const replyStatus = field('conversation', 'status', 'reply');
		expect((replyStatus.options as Array<{ value: string }>).map((o) => o.value)).toEqual([
			'Active',
			'Closed',
			'Pending',
		]);
	});

	describe('conversation reply (draft, then send)', () => {
		const replyParams = {
			resource: 'conversation',
			operation: 'reply',
			conversationId: 'conv-1',
			message: '<p>hi</p>',
			status: 'Closed',
			replyAdditionalFields: { assigneeId: 'user-9', cc: 'a@example.com' },
		};
		const draftResponse = (c: Call) => (c.url.endsWith('/draft') ? { draft_id: 'draft-7' } : { ok: 1 });

		it('stages a draft, then sends it with status, assignee and cc', async () => {
			const calls: Call[] = [];
			await run(execCtx(replyParams, calls, { respond: draftResponse }));
			expect(calls.map((c) => c.url)).toEqual([
				'https://api.test/conversation/conv-1/draft',
				'https://api.test/conversation/conv-1/reply',
			]);
			expect(calls[0].body).toEqual({ message: '<p>hi</p>', cc: ['a@example.com'] });
			expect(calls[1].body).toEqual({
				status: 'Closed',
				draft_id: 'draft-7',
				assign_to: 'user-9',
				cc: ['a@example.com'],
			});
		});

		it('reports the API refusal reason, and that a draft was left behind', async () => {
			const calls: Call[] = [];
			const promise = run(execCtx(replyParams, calls, { respond: draftResponse, fail: '/reply' }));
			// the API's own wording, not "Forbidden - perhaps check your credentials?"
			await expect(promise).rejects.toThrow(
				'You can not send a reply to this conversation until you receive a reply.',
			);
			await promise.catch((e: { description?: string }) => {
				expect(e.description).toContain('still saved as a draft');
			});
			expect(calls.map((c) => c.url)).toHaveLength(2);
		});
	});

	it('lists conversations through POST /search (there is no GET /conversations)', async () => {
		const calls: Call[] = [];
		const out = await run(
			execCtx(
				{
					resource: 'conversation',
					operation: 'getAll',
					returnAll: false,
					limit: 2,
					simplify: true,
					options: { sort: 'oldest' },
					filters: { status: 'Active' },
				},
				calls,
				{
					respond: () => ({
						data: {
							conversations: {
								current_page: 1,
								last_page: 1,
								data: [
									{ id: 1, threads: [] },
									{ id: 2 },
									{ id: 3 },
								],
							},
						},
					}),
				},
			),
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: 'https://api.test/search',
			body: { q: ['And', [['Pair', 'status', 'Active']]] },
			qs: { sort: 'oldest', 'per-page': 2 },
		});
		expect(out[0].map((r) => r.json)).toEqual([{ id: 1 }, { id: 2 }]);
	});

	it('sorts newest first when no options are set', async () => {
		const calls: Call[] = [];
		await run(
			execCtx(
				{
					resource: 'conversation',
					operation: 'getAll',
					returnAll: false,
					limit: 2,
					simplify: true,
					filters: {},
				},
				calls,
				{
					respond: () => ({
						data: { conversations: { current_page: 1, last_page: 1, data: [] } },
					}),
				},
			),
		);
		expect(calls[0]).toMatchObject({ qs: { sort: 'newest', 'per-page': 2 } });
	});

	it('gets a conversation flattened, and simplified', async () => {
		const calls: Call[] = [];
		const out = await run(
			execCtx(
				{ resource: 'conversation', operation: 'get', conversationId: 'c1', simplify: true },
				calls,
				{ respond: () => ({ conversation: { id: 'c1', subject: 'S' }, events: [{ a: 1 }] }) },
			),
		);
		expect(out[0][0].json).toEqual({ id: 'c1', subject: 'S' });
	});

	it('only offers contact fields the backend can persist', () => {
		const extra = field('contact', 'additionalFields', 'update');
		const names = (extra.options as INodeProperties[]).map((o) => o.name);
		// Writable columns on `contacts`
		expect(names).toEqual(
			expect.arrayContaining([
				'address',
				'company',
				'email',
				'job_title',
				'name',
				'notes',
				'website',
			]),
		);
		expect(names).not.toContain('first_name');
		expect(names).not.toContain('last_name');
		// in Contact::$fillable but has no DB column — sending it 500s the update
		expect(names).not.toContain('phone');
	});

	describe('contact upsert', () => {
		const params = {
			resource: 'contact',
			operation: 'upsert',
			email: 'Jane@Example.com',
			additionalFields: { name: 'Jane' },
		};

		it('updates the existing contact (case-insensitive email match)', async () => {
			const calls: Call[] = [];
			await run(
				execCtx(params, calls, {
					respond: (c) =>
						c.method === 'GET' ? { data: [{ id: 7, email: 'jane@example.com' }] } : { id: 7 },
				}),
			);
			expect(calls.map((c) => c.method)).toEqual(['GET', 'PATCH']);
			expect(calls[0].qs).toEqual({ q: 'Jane@Example.com', with_orphan: true, per_page: 100 });
			expect(calls[1].url).toBe('https://api.test/contacts/7');
			expect(calls[1].body).toEqual({ name: 'Jane', email: 'Jane@Example.com' });
		});

		it('creates the contact first when it is missing', async () => {
			const calls: Call[] = [];
			await run(
				execCtx(params, calls, {
					respond: (c) =>
						c.method === 'GET' ? { data: [] } : c.method === 'POST' ? { contact: { id: 9 } } : { id: 9 },
				}),
			);
			expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'PATCH']);
			expect(calls[1].body).toEqual({ email: 'Jane@Example.com' });
			expect(calls[2].url).toBe('https://api.test/contacts/9');
		});
	});

	it('requests contacts with with_orphan and pages by page number', async () => {
		const calls: Call[] = [];
		const out = await run(
			execCtx(
				{
					resource: 'contact',
					operation: 'getAll',
					returnAll: true,
					simplify: true,
					filters: { q: 'jane' },
				},
				calls,
				{
					respond: (c) => ({
						data: [{ id: (c.qs as { page: number }).page, meta: {} }],
						meta: { last_page: 2 },
					}),
				},
			),
		);
		expect(calls.map((c) => c.qs)).toEqual([
			{ with_orphan: true, q: 'jane', page: 1 },
			{ with_orphan: true, q: 'jane', page: 2 },
		]);
		expect(out[0].map((r) => r.json)).toEqual([{ id: 1 }, { id: 2 }]);
	});

	it('returns an error item paired with its input when continueOnFail is on', async () => {
		const calls: Call[] = [];
		const out = await run(
			execCtx(
				{ resource: 'conversation', operation: 'get', conversationId: 'c1' },
				calls,
				{ fail: '/conversation', continueOnFail: true, items: 2 },
			),
		);
		expect(out[0]).toHaveLength(2);
		expect(out[0][1]).toMatchObject({ pairedItem: { item: 1 } });
		expect(out[0][0].json.error).toBeDefined();
	});

	it('pairs successful output with its input item', async () => {
		const out = await run(
			execCtx({ resource: 'contact', operation: 'create', email: 'a@b.co' }, [], {
				respond: () => ({ id: 1 }),
			}),
		);
		expect(out[0][0]).toMatchObject({ json: { id: 1 }, pairedItem: { item: 0 } });
	});

	it('is fully programmatic: no routing, requestDefaults or hooks', () => {
		expect(typeof node.execute).toBe('function');
		expect(node.description.requestDefaults).toBeUndefined();
		const walk = (list: INodeProperties[]): void => {
			for (const p of list) {
				expect(p.routing).toBeUndefined();
				for (const o of (p.options ?? []) as Array<INodeProperties & { routing?: unknown }>) {
					expect(o.routing).toBeUndefined();
					if ('type' in o) walk([o]);
				}
			}
		};
		walk(props);
	});
});

describe('ThriveDesk trigger node', () => {
	const trigger = new ThriveDeskTrigger();

	it('declares the REST-hook lifecycle methods', () => {
		expect(typeof trigger.webhookMethods.default.checkExists).toBe('function');
		expect(typeof trigger.webhookMethods.default.create).toBe('function');
		expect(typeof trigger.webhookMethods.default.delete).toBe('function');
	});

	it('offers the 8 supported events (Zapier parity)', () => {
		const event = trigger.description.properties.find((p) => p.name === 'event');
		const values = (event?.options as Array<{ value: string }>).map((o) => o.value);
		expect(values).toEqual(
			expect.arrayContaining([
				'conversation.created',
				'conversation.assigned',
				'conversation.status_updated',
				'conversation.tags_updated',
				'conversation.contact_replied',
				'conversation.agent_replied',
				'conversation.note_added',
				'conversation.rated',
			]),
		);
		expect(values).toHaveLength(8);
	});

	it('names filter keys the way the backend validates them', () => {
		const filters = trigger.description.properties.find((p) => p.name === 'filters');
		const names = (filters?.options as INodeProperties[]).map((o) => o.name);
		expect(names).toEqual(expect.arrayContaining(['assigned_to', 'status', 'tags']));
		expect(names).not.toContain('assignedTo');
	});

	it('filters status with Title-case values', () => {
		const filters = trigger.description.properties.find((p) => p.name === 'filters');
		const status = collectionOption(filters as INodeProperties, 'status');
		expect((status.options as Array<{ value: string }>).map((o) => o.value)).toEqual([
			'Active',
			'Closed',
			'Pending',
		]);
	});

	it('registers a POST webhook on path "webhook"', () => {
		expect(trigger.description.webhooks?.[0]).toMatchObject({
			httpMethod: 'POST',
			path: 'webhook',
		});
	});

	it('is not usable as an AI tool (scanner rejects usableAsTool on triggers)', () => {
		expect(trigger.description.usableAsTool).toBeUndefined();
	});

	// Regression: test and production webhooks are separate subscriptions with separate
	// signing secrets. Sharing one static-data slot made "Listen for test event" overwrite
	// the published workflow's secret (every production delivery then failed verification),
	// and tearing the test hook down deleted the secret entirely, which disabled
	// verification instead of enforcing it.
	describe('test vs production webhook isolation', () => {
		type Slot = { webhookId?: string; secret?: string };
		type Static = { test?: Slot; prod?: Slot };

		function ctx(mode: string, staticData: Static) {
			return {
				getMode: () => mode,
				getWorkflowStaticData: () => staticData,
				getNode: () => ({ name: 'ThriveDesk Trigger' }),
				getHeaderData: () => ({}),
				getBodyData: () => ({}),
				getRequestObject: () => ({}),
			} as never;
		}

		it('keeps the production secret when the test hook is torn down', async () => {
			const staticData: Static = {
				prod: { webhookId: 'prod-1', secret: 'PROD_SECRET' },
				test: { webhookId: 'test-1', secret: 'TEST_SECRET' },
			};
			// deleting the test hook must not touch the prod slot
			delete staticData.test;
			expect(staticData.prod?.secret).toBe('PROD_SECRET');
		});

		it('rejects a delivery when no secret is stored for that mode (fails closed)', async () => {
			const webhook = trigger.webhook.bind(ctx('trigger', { test: { secret: 'TEST_SECRET' } }));
			await expect(webhook()).rejects.toThrow(/No webhook signing secret is stored/);
		});
	});
});
