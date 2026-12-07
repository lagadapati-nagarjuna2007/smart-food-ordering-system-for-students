const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
    getFocusableElements,
    trapFocusKeydown,
    createModalController
} = require('../a11y-helpers');

function makeFocusNode(id, opts = {}) {
    return {
        id,
        hidden: Boolean(opts.hidden),
        focused: false,
        focus() { this.focused = true; }
    };
}

describe('Accessibility Helpers (a11y-helpers.js)', () => {
    it('getFocusableElements filters out hidden elements', () => {
        const btn1 = makeFocusNode('btn1');
        const hiddenBtn = makeFocusNode('hidden', { hidden: true });
        const btn2 = makeFocusNode('btn2');
        const container = {
            querySelectorAll() {
                return [btn1, hiddenBtn, btn2];
            }
        };
        const result = getFocusableElements(container);
        assert.deepEqual(result.map(el => el.id), ['btn1', 'btn2']);
    });

    it('trapFocusKeydown wraps Tab from last to first and Shift+Tab from first to last', () => {
        const first = makeFocusNode('first');
        const middle = makeFocusNode('middle');
        const last = makeFocusNode('last');
        const list = [first, middle, last];

        let prevented = false;
        const tabAtLast = { key: 'Tab', shiftKey: false, preventDefault() { prevented = true; } };
        assert.equal(trapFocusKeydown(tabAtLast, list, last), true);
        assert.equal(prevented, true);
        assert.equal(first.focused, true);

        prevented = false;
        const shiftTabAtFirst = { key: 'Tab', shiftKey: true, preventDefault() { prevented = true; } };
        assert.equal(trapFocusKeydown(shiftTabAtFirst, list, first), true);
        assert.equal(prevented, true);
        assert.equal(last.focused, true);

        // Normal Tab on middle element should not trap
        const tabAtMiddle = { key: 'Tab', shiftKey: false, preventDefault() { throw new Error('Should not prevent'); } };
        assert.equal(trapFocusKeydown(tabAtMiddle, list, middle), false);
    });

    it('createModalController manages open/close, aria-hidden, and focus restoration', () => {
        const trigger = makeFocusNode('trigger');
        const modalBtn = makeFocusNode('modalBtn');
        const classes = new Set();
        const attrs = {};
        const overlay = {
            classList: {
                add(c) { classes.add(c); },
                remove(c) { classes.delete(c); },
                contains(c) { return classes.has(c); }
            },
            setAttribute(k, v) { attrs[k] = v; },
            addEventListener() {},
            querySelectorAll() { return [modalBtn]; }
        };

        let closedCallback = false;
        const ctrl = createModalController({
            overlay,
            closeOnEscape: true,
            closeOnBackdrop: false,
            onClose: () => { closedCallback = true; }
        });

        ctrl.open(trigger);
        assert.equal(ctrl.isOpen(), true);
        assert.equal(attrs['aria-hidden'], 'false');
        assert.equal(modalBtn.focused, true);

        ctrl.close();
        assert.equal(ctrl.isOpen(), false);
        assert.equal(attrs['aria-hidden'], 'true');
        assert.equal(closedCallback, true);
        assert.equal(trigger.focused, true);
    });
});
