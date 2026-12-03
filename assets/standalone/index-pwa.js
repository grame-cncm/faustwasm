
/**
 * @file index-pwa.js
 * Entry point for initializing and managing the Faust PWA instance.
 *
 * ## Overview
 * This script dynamically imports {@link createFaustPWA} from `faust-pwa.js`,
 * creates the Faust PWA controller, and manages user-activation of the
 * Web Audio API (click/touch) as well as visibility-based suspension.
 *
 * ## Responsibilities
 * - Dynamically import `createFaustPWA` (ES module)
 * - Create the PWA instance for the selected DSP
 * - Resume/suspend AudioContext on user interaction or page visibility changes
 * - Activate/deactivate MIDI and sensors
 *
 * ## Emitted Events (from FaustPWA)
 * - `created` — DSP and UI successfully initialized
 * - `started` — Audio, MIDI, and sensors activated
 * - `stopped` — Audio, MIDI, and sensors deactivated
 * - `destroy` — Resources released
 * - `error` — Operational error; see event.detail.error
 *
 * @module index-pwa
 */

// Set to > 0 if the DSP is polyphonic
const FAUST_DSP_VOICES = 0;

(async () => {

    const { FaustPWA } = await import("./faust-pwa.js");

    /** @type {HTMLDivElement} */
    const divFaustUI = document.getElementById("div-faust-ui");

    // Declare faustNode as a global variable
    const pwa = new FaustPWA({ dspName: "FAUST_DSP_NAME", voices: FAUST_DSP_VOICES, uiContainer: divFaustUI });

    // Create PWA and UI
    await pwa.create();

    // Event listener to handle user interaction. Both calls start their work
    // synchronously, with nothing awaited before them, so that iOS keeps the
    // context resume and the sensor permission request inside the user
    // activation. Kept for the life of the page: a tap is also what resumes a
    // context iOS interrupted (phone call, Siri) while the page stayed visible.
    // Repeated calls are cheap: the activation is shared, and resuming a
    // running context does nothing.
    function handleUserInteraction() {

        // Resume AudioContext synchronously
        pwa.resumeAudioContext();

        // Activate MIDI and Sensors
        pwa.activateMIDISensors();
    }

    // Only the events that grant a user activation on a touch screen as well:
    // touchend (iOS), click, keydown. pointerdown and touchstart do not when
    // the pointer is a finger, so a permission request made from them is
    // rejected, and iOS may then deny the next one without asking.
    window.addEventListener('touchend', handleUserInteraction, { passive: true });
    window.addEventListener('click', handleUserInteraction);
    window.addEventListener('keydown', handleUserInteraction);

    // Suspend AudioContext, MIDI and Sensors when the page is hidden, and
    // bring them back when it is shown again
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {

            // Suspend AudioContext
            pwa.suspendAudioContext();

            // Deactivate MIDI and Sensors
            pwa.deactivateMIDISensors();
        } else {

            // Allowed without a gesture once the context has been started by
            // one; otherwise the next tap does it
            pwa.resumeAudioContext().catch(() => { });

            // Only if the sensor permission was already answered
            pwa.reactivateMIDISensors();
        }
    });

})();
