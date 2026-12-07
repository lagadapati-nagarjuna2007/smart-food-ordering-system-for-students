(function(root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.CanteenA11y = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
    var FOCUSABLE_SELECTOR = [
        'a[href]',
        'button:not([disabled])',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex]:not([tabindex="-1"])'
    ].join(', ');

    function isElementVisible(el) {
        if (!el || el.hidden) return false;
        if (typeof getComputedStyle === 'function') {
            var style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return true;
    }

    function getFocusableElements(container) {
        if (!container || typeof container.querySelectorAll !== 'function') return [];
        var nodes = container.querySelectorAll(FOCUSABLE_SELECTOR);
        var result = [];
        for (var i = 0; i < nodes.length; i++) {
            if (isElementVisible(nodes[i])) {
                result.push(nodes[i]);
            }
        }
        return result;
    }

    function trapFocusKeydown(event, focusableElements, activeElement) {
        if (!event || event.key !== 'Tab') return false;
        if (!focusableElements || focusableElements.length === 0) {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            return true;
        }

        var first = focusableElements[0];
        var last = focusableElements[focusableElements.length - 1];
        var current = activeElement || (typeof document !== 'undefined' ? document.activeElement : null);

        if (event.shiftKey) {
            if (current === first || focusableElements.indexOf(current) === -1) {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                if (typeof last.focus === 'function') last.focus();
                return true;
            }
        } else {
            if (current === last || focusableElements.indexOf(current) === -1) {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                if (typeof first.focus === 'function') first.focus();
                return true;
            }
        }
        return false;
    }

    function createModalController(options) {
        var overlay = options.overlay;
        var closeOnEscape = options.closeOnEscape !== false;
        var closeOnBackdrop = Boolean(options.closeOnBackdrop);
        var onClose = typeof options.onClose === 'function' ? options.onClose : null;
        var lastFocused = null;
        var keydownHandler = null;

        function close() {
            if (!overlay) return;
            overlay.classList.remove('open');
            overlay.setAttribute('aria-hidden', 'true');
            if (keydownHandler && typeof document !== 'undefined') {
                document.removeEventListener('keydown', keydownHandler);
                keydownHandler = null;
            }
            if (onClose) onClose();
            if (lastFocused && typeof lastFocused.focus === 'function') {
                if (typeof document === 'undefined' || !document.contains || document.contains(lastFocused)) {
                    lastFocused.focus();
                }
            }
            lastFocused = null;
        }

        function open(triggerEl) {
            if (!overlay) return;
            lastFocused = triggerEl || (typeof document !== 'undefined' ? document.activeElement : null);
            overlay.classList.add('open');
            overlay.setAttribute('aria-hidden', 'false');

            var focusable = getFocusableElements(overlay);
            if (focusable.length > 0 && typeof focusable[0].focus === 'function') {
                focusable[0].focus();
            }

            if (typeof document !== 'undefined') {
                if (keydownHandler) document.removeEventListener('keydown', keydownHandler);
                keydownHandler = function(e) {
                    if (!overlay.classList.contains('open')) return;
                    if (closeOnEscape && e.key === 'Escape') {
                        e.preventDefault();
                        close();
                        return;
                    }
                    if (e.key === 'Tab') {
                        trapFocusKeydown(e, getFocusableElements(overlay), document.activeElement);
                    }
                };
                document.addEventListener('keydown', keydownHandler);
            }
        }

        if (overlay && closeOnBackdrop) {
            overlay.addEventListener('click', function(e) {
                if (e.target === overlay) close();
            });
        }

        return {
            open: open,
            close: close,
            isOpen: function() { return Boolean(overlay && overlay.classList.contains('open')); }
        };
    }

    return {
        FOCUSABLE_SELECTOR: FOCUSABLE_SELECTOR,
        getFocusableElements: getFocusableElements,
        trapFocusKeydown: trapFocusKeydown,
        createModalController: createModalController
    };
});
