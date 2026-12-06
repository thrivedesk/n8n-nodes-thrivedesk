import type { INodeProperties } from 'n8n-workflow';
import { getManyFields, simplifyField } from './shared';

const R = 'contact';

// Writable contact columns. This is the intersection of Contact::$fillable and the
// actual `contacts` table: `phone` is in $fillable but has no column, so sending it
// makes the update blow up with "Unknown column 'phone' in 'field list'". Anything
// outside this list is silently dropped by ContactController::update().
const CONTACT_FIELDS: Array<{ name: string; displayName: string }> = [
	{ displayName: 'Address', name: 'address' },
	{ displayName: 'Company', name: 'company' },
	{ displayName: 'Job Title', name: 'job_title' },
	{ displayName: 'Name', name: 'name' },
	{ displayName: 'Notes', name: 'notes' },
	{ displayName: 'Website', name: 'website' },
];

function contactFieldOptions(extra: INodeProperties[] = []): INodeProperties[] {
	const base = CONTACT_FIELDS.map(({ displayName, name }) => ({
		displayName,
		name,
		type: 'string' as const,
		default: '',
	}));
	return [...base, ...extra].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

const contactLocator: INodeProperties = {
	displayName: 'Contact',
	name: 'contactId',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	description: 'The contact to operate on',
	displayOptions: { show: { resource: [R], operation: ['update', 'get'] } },
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: { searchListMethod: 'searchContacts', searchable: true },
		},
		{
			displayName: 'By ID',
			name: 'id',
			type: 'string',
			placeholder: 'e.g. 12345',
		},
	],
};

export const contactOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: [R] } },
		default: 'create',
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Create a contact',
				description: 'Create a contact from an email address',
			},
			{
				name: 'Create or Update',
				value: 'upsert',
				action: 'Create or update a contact',
				description: 'Create a new record, or update the current one if it already exists (upsert)',
			},
			{
				name: 'Get',
				value: 'get',
				action: 'Get a contact',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many contacts',
			},
			{
				name: 'Update',
				value: 'update',
				action: 'Update a contact',
			},
		],
	},
];

export const contactFields: INodeProperties[] = [
	contactLocator,

	// ----- Create / Create or Update: email is the identity key -----
	{
		displayName: 'Email',
		name: 'email',
		type: 'string',
		placeholder: 'e.g. customer@example.com',
		required: true,
		default: '',
		description: 'Email address; the identity key used for upsert',
		displayOptions: { show: { resource: [R], operation: ['create', 'upsert'] } },
	},
	{
		// Not offered on plain Create: POST /contacts persists only the email and
		// silently discards everything else. Use Create or Update to set details.
		displayName: 'Optional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: { show: { resource: [R], operation: ['upsert', 'update'] } },
		options: contactFieldOptions([
			{
				displayName: 'Email',
				name: 'email',
				type: 'string',
				default: '',
				placeholder: 'e.g. customer@example.com',
				description: 'Update the email address (Update operation only)',
				displayOptions: { show: { '/operation': ['update'] } },
			},
		]),
	},

	// ----- Get Many -----
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { resource: [R], operation: ['getAll'] } },
		options: [
			{
				displayName: 'Inbox Name or ID',
				name: 'inbox',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getInboxes' },
				default: '',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Search',
				name: 'q',
				type: 'string',
				default: '',
				placeholder: 'e.g. jane or jane@example.com',
				description: 'Match against contact name or email address',
			},
		],
	},
	...getManyFields(R),
	simplifyField(R, ['get', 'getAll']),
];
