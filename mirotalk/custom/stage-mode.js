/**
 * 3Boxes HRMS — presentation stage-mode controller (Feature 1).
 *
 * Toggles a `presentation-mode` class on <body> the moment ANY screen-share
 * tile is live in the room — LOCAL or REMOTE. MiroTalk SFU marks screen
 * tiles the same way for both engines (RoomClient.js):
 *
 *     producer (local share) : div.Camera[data-media-type='screenType']
 *     consumer (remote share): div.Camera[data-media-type='screenType']
 *
 * The CSS (css/stage-mode.css) keys off BOTH the class and the modern
 * `:has()` selector, so:
 *   - modern browsers get zero-JS automatic toggling via :has(), and
 *   - this MutationObserver keeps the class API for anything that needs to
 *     key off it (analytics, keyboard shortcuts, future engines) and covers
 *     engines where :has() is unavailable.
 *
 * The observer reverts the class automatically when the share track ends
 * (the tile is removed from the DOM). Zero dependencies, ~1 KB.
 */
(function () {
    'use strict';

    var SCREEN_TILE_SELECTOR = "#videoMediaContainer > .Camera[data-media-type='screenType']";
    var CLASS_NAME = 'presentation-mode';

    function hasScreenTile() {
        return !!document.querySelector(SCREEN_TILE_SELECTOR);
    }

    function sync() {
        var active = hasScreenTile();
        // Avoid churn: classList.toggle is a no-op when the state matches.
        document.body.classList.toggle(CLASS_NAME, active);
        var container = document.getElementById('videoMediaContainer');
        if (container) container.classList.toggle(CLASS_NAME, active);
    }

    function start() {
        var container = document.getElementById('videoMediaContainer');
        if (!container) {
            // The room view mounts after RoomClient.js boots — wait for it.
            setTimeout(start, 400);
            return;
        }
        sync();
        // Observe tile enter/leave (screen share start/stop, peer changes).
        var observer = new MutationObserver(function () { sync(); });
        observer.observe(container, { childList: true, subtree: false, attributes: false });
        // Track attribute flips too (a camera tile can be re-labeled to screen).
        var attrObserver = new MutationObserver(function (mutations) {
            for (var i = 0; i < mutations.length; i++) {
                if (mutations[i].attributeName === 'data-media-type') { sync(); break; }
            }
        });
        attrObserver.observe(container, { attributes: true, attributeFilter: ['data-media-type'], subtree: true });
        window.addEventListener('beforeunload', function () {
            observer.disconnect();
            attrObserver.disconnect();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
