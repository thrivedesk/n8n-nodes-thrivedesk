import type { IDataObject, INodeProperties } from 'n8n-workflow';

// Verbose nested fields stripped when "Simplify" is enabled (>10 fields rule, §1.5).
const HEAVY_FIELDS = ['threads', 'events', 'messages', 'custom_fields', 'attachments', 'meta'];

/** When `simplify` is on, drop the heavy nested fields so the result stays compact. */
export function simplifyItem(json: IDataObject, simplify: boolean): IDataObject {
	if (!simplify) return json;
	const out = { ...json };
	for (const field of HEAVY_FIELDS) delete out[field];
	return out;
}

/** returnAll / limit pair for "Get Many" operations. */
export function getManyFields(resource: string, operation = 'getAll'): INodeProperties[] {
	return [
		{
			displayName: 'Return All',
			name: 'returnAll',
			type: 'boolean',
			default: false,
			description: 'Whether to return all results or only up to a given limit',
			displayOptions: { show: { resource: [resource], operation: [operation] } },
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			default: 50,
			typeOptions: { minValue: 1, maxValue: 100 },
			description: 'Max number of results to return',
			displayOptions: {
				show: { resource: [resource], operation: [operation], returnAll: [false] },
			},
		},
	];
}

// Reusable "Simplify" boolean for read operations.
export function simplifyField(resource: string, operations: string[]): INodeProperties {
	return {
		displayName: 'Simplify',
		name: 'simplify',
		type: 'boolean',
		default: true,
		description: 'Whether to return a simplified version of the response instead of the raw data',
		displayOptions: { show: { resource: [resource], operation: operations } },
	};
}
