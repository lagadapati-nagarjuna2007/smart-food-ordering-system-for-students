const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_KEY;

const { getPreviousMonthPeriod, buildMonthlyReport } = require('../cronReport');

describe('Monthly Cron Report Date Calculation', () => {
    it('targets the previous month when run on the 1st of a month', () => {
        const period = getPreviousMonthPeriod(new Date('2026-05-01T09:00:00.000Z'));
        assert.equal(period.year, 2026);
        assert.equal(period.month, 3); // April (0-indexed)
        assert.equal(period.monthName, 'April');
        assert.equal(period.startDate, '2026-04-01T00:00:00.000Z');
        assert.equal(period.endDate, '2026-04-30T23:59:59.999Z');
    });

    it('rolls back to December of the previous year when run on January 1st', () => {
        const period = getPreviousMonthPeriod(new Date('2026-01-01T09:00:00.000Z'));
        assert.equal(period.year, 2025);
        assert.equal(period.month, 11); // December (0-indexed)
        assert.equal(period.monthName, 'December');
        assert.equal(period.startDate, '2025-12-01T00:00:00.000Z');
        assert.equal(period.endDate, '2025-12-31T23:59:59.999Z');
    });

    it('builds report summary for the previous month using injected Supabase client', async () => {
        const mockClient = {
            from() {
                const chain = {
                    select: () => chain,
                    in: () => chain,
                    gte: () => chain,
                    lte: async () => ({
                        data: [
                            { id: '1', total: '₹150', items: [{ name: 'Masala Dosa', qty: 3 }], status: 'Paid' },
                            { id: '2', total: '₹30', items: [{ name: 'Masala Chai', qty: 2 }], status: 'Collected' }
                        ],
                        error: null
                    })
                };
                return chain;
            }
        };

        const text = await buildMonthlyReport(new Date('2026-05-01T09:00:00.000Z'), mockClient);
        assert.match(text, /Monthly Report — April 2026/);
        assert.match(text, /₹180\.00/);
        assert.match(text, /Total Orders:\* 2/);
        assert.match(text, /Masala Dosa — 3 sold/);
    });
});
