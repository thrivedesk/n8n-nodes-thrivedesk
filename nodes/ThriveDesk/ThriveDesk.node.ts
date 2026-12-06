import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { loadOptions, listSearch } from './methods';
import { conversationHandlers } from './execute/conversation';
import { contactHandlers } from './execute/contact';
import {
	conversationFields,
	conversationOperations,
} from './descriptions/ConversationDescription';
import { contactFields, contactOperations } from './descriptions/ContactDescription';

export class ThriveDesk implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'ThriveDesk',
		name: 'thriveDesk',
		// single asset on purpose: the mark is a solid brand tile that reads on both
		// themes. `icon-prefer-themed-variants` warns here; a themed pair would need a
		// genuinely different dark file (`icon-validation` rejects duplicates).
		icon: 'file:thrivedesk.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Work with ThriveDesk conversations and contacts',
		defaults: { name: 'ThriveDesk' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'thriveDeskOAuth2Api', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				default: 'conversation',
				options: [
					{ name: 'Contact', value: 'contact' },
					{ name: 'Conversation', value: 'conversation' },
				],
			},
			...conversationOperations,
			...conversationFields,
			...contactOperations,
			...contactFields,
		],
	};

	methods = {
		loadOptions,
		listSearch,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const handlers = resource === 'contact' ? contactHandlers : conversationHandlers;
				const handler = handlers[operation];
				if (!handler) {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operation}" is not supported for ${resource}`,
						{ itemIndex: i },
					);
				}

				const rows = await handler.call(this, i);
				returnData.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(rows), {
						itemData: { item: i },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message } as IDataObject,
						pairedItem: { item: i },
					});
					continue;
				}
				const description = (error as { description?: string | null }).description;
				throw new NodeOperationError(this.getNode(), error as Error, {
					itemIndex: i,
					...(description ? { description } : {}),
				});
			}
		}

		return [returnData];
	}
}
