import { simplifyItem } from '../nodes/ThriveDesk/descriptions/shared';

const json = {
	id: 1,
	subject: 'Hi',
	status: 'active',
	threads: [{ a: 1 }],
	events: [{ b: 2 }],
	custom_fields: { x: 1 },
};

describe('simplifyItem', () => {
	it('strips heavy nested fields when simplify is on', () => {
		expect(simplifyItem(json, true)).toEqual({ id: 1, subject: 'Hi', status: 'active' });
	});

	it('returns the raw object when simplify is off', () => {
		const out = simplifyItem(json, false);
		expect(out).toHaveProperty('threads');
		expect(out).toHaveProperty('events');
	});
});
