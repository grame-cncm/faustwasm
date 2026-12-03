// Set to > 0 if the DSP is polyphonic
const FAUST_DSP_VOICES = 0;

/**
 * @typedef {import("./faustwasm").FaustAudioWorkletNode} FaustAudioWorkletNode
 * @typedef {import("./faustwasm").FaustDspMeta} FaustDspMeta
 * @typedef {import("./faustwasm").FaustUIDescriptor} FaustUIDescriptor
 * @typedef {import("./faustwasm").FaustUIGroup} FaustUIGroup
 * @typedef {import("./faustwasm").FaustUIItem} FaustUIItem
 */

/**
 * Registers the service worker.
 */
if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./service-worker.js")
            .then(reg => console.log("Service Worker registered", reg))
            .catch(err => console.log("Service Worker registration failed", err));
    });
}

/** @type {HTMLSpanElement} */
const $spanAudioInput = document.getElementById("audio-input");
/** @type {HTMLSpanElement} */
const $spanMidiInput = document.getElementById("midi-input");
/** @type {HTMLSelectElement} */
const $selectAudioInput = document.getElementById("select-audio-input");
/** @type {HTMLSelectElement} */
const $selectMidiInput = document.getElementById("select-midi-input");
/** @type {HTMLSelectElement} */
const $selectMidiChannel = document.getElementById("select-midi-channel");
/** @type {HTMLSelectElement} */
const $buttonDsp = document.getElementById("button-dsp");
/** @type {HTMLDivElement} */
const $divFaustUI = document.getElementById("div-faust-ui");

/** @type {typeof AudioContext} */
const AudioCtx = window.AudioContext || window.webkitAudioContext;
const audioContext = new AudioCtx({ latencyHint: 0.00001 });
audioContext.destination.channelInterpretation = "discrete";
audioContext.suspend();

$buttonDsp.disabled = true;

// Declare faustNode as a global variable
let faustNode;

// requestPermissions from create-node.js, once loaded: the button handler
// cannot import it itself, since that would await before the request
let requestPermissions = null;

// Called at load time
(async () => {

    const createNode = await import("./create-node.js");
    const { createFaustNode, createKey2MIDI, connectToAudioInput, createFaustUI } = createNode;
    requestPermissions = createNode.requestPermissions;

    /**
    * @param {FaustAudioWorkletNode} faustNode 
    */
    const buildAudioDeviceMenu = async (faustNode) => {

        let inputStreamNode = null;
        const handleDeviceChange = async () => {
            const devicesInfo = await navigator.mediaDevices.enumerateDevices();
            $selectAudioInput.innerHTML = "";
            devicesInfo.forEach((deviceInfo, i) => {
                const { kind, deviceId, label } = deviceInfo;
                if (kind === "audioinput") {
                    const option = new Option(label || `microphone ${i + 1}`, deviceId);
                    $selectAudioInput.add(option);
                }
            });
        }
        await handleDeviceChange();
        navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange)
        $selectAudioInput.onchange = async () => {
            const id = $selectAudioInput.value;
            if (faustNode.getNumInputs() > 0) {
                inputStreamNode = await connectToAudioInput(audioContext, id, faustNode, inputStreamNode);
            }
        };

        // Connect to the default audio input device
        if (faustNode.getNumInputs() > 0) {
            inputStreamNode = await connectToAudioInput(audioContext, null, faustNode, inputStreamNode);
        }
    };

    /**
     * @param {FaustAudioWorkletNode} faustNode 
     */
    const buildMidiDeviceMenu = async (faustNode) => {

        // Keyboard to MIDI handling - create but don't start yet
        let keyboard2MIDI = createKey2MIDI((event) => faustNode.midiMessage(event));
        let isKeyboardActive = false;

        // Received MIDI channel: the default comes from the DSP's
        // [midichannel:N] option. The computer keyboard plays on it, so that
        // it is still heard once a channel is chosen.
        $selectMidiChannel.add(new Option("All", "0"));
        for (let channel = 1; channel <= 16; channel++) {
            $selectMidiChannel.add(new Option(String(channel), String(channel)));
        }
        const setMidiChannel = (channel) => {
            faustNode.setMidiChannel(channel);
            $selectMidiChannel.value = String(faustNode.getMidiChannel());
            keyboard2MIDI.channel = faustNode.getMidiChannel() || 1;
        };
        setMidiChannel(faustNode.getMidiChannel());
        $selectMidiChannel.onchange = () => setMidiChannel(Number($selectMidiChannel.value));

        const midiAccess = await navigator.requestMIDIAccess();
        /** @type {WebMidi.MIDIInput} */
        let currentInput;
        /**
         * @param {WebMidi.MIDIMessageEvent} e
         */
        const handleMidiMessage = e => faustNode.midiMessage(e.data);
        const handleStateChange = () => {
            const { inputs } = midiAccess;
            // Check if we need to rebuild the menu
            const expectedOptions = inputs.size + 2; // +1 for "Select..." and +1 for "Keyboard"
            if ($selectMidiInput.options.length === expectedOptions) return;

            if (currentInput) currentInput.removeEventListener("midimessage", handleMidiMessage);
            $selectMidiInput.innerHTML = '<option value="-1" disabled selected>Select...</option>';

            // Add computer keyboard option
            const keyboardOption = new Option("Computer Keyboard", "Computer Keyboard");
            $selectMidiInput.add(keyboardOption);

            // Add MIDI device options
            inputs.forEach((midiInput) => {
                const { name, id } = midiInput;
                const option = new Option(name, id);
                $selectMidiInput.add(option);
            });
        };
        handleStateChange();
        midiAccess.addEventListener("statechange", handleStateChange);
        $selectMidiInput.onchange = () => {
            // Disconnect previous MIDI input
            if (currentInput) currentInput.removeEventListener("midimessage", handleMidiMessage);
            currentInput = null;

            // Stop Computer Keyboard if it was active
            if (isKeyboardActive) {
                keyboard2MIDI.stop();
                isKeyboardActive = false;
            }

            const selectedValue = $selectMidiInput.value;

            if (selectedValue === "Computer Keyboard") {
                // Activate keyboard MIDI
                keyboard2MIDI.start();
                isKeyboardActive = true;
            } else {
                // Activate selected MIDI device
                currentInput = midiAccess.inputs.get(selectedValue);
                if (currentInput) {
                    currentInput.addEventListener("midimessage", handleMidiMessage);
                }
            }
        };
    };

    // To test the ScriptProcessorNode mode
    // const { faustNode, dspMeta: { name } } = await createFaustNode(audioContext, "FAUST_DSP_NAME", FAUST_DSP_VOICES, true);
    const result = await createFaustNode(audioContext, "FAUST_DSP_NAME", FAUST_DSP_VOICES);
    faustNode = result.faustNode;  // Assign to the global variable
    if (!faustNode) throw new Error("Faust DSP not compiled");

    // Create the Faust UI
    await createFaustUI($divFaustUI, faustNode);

    // Connect the Faust node to the audio output
    faustNode.connect(audioContext.destination);

    // Build the audio device menu, for a DSP with input channels (not
    // numberOfInputs: a ScriptProcessorNode always has one port)
    if (faustNode.getNumInputs() > 0) await buildAudioDeviceMenu(faustNode);
    else $spanAudioInput.hidden = true;

    // Build the MIDI device menu
    if (navigator.requestMIDIAccess) await buildMidiDeviceMenu(faustNode);
    else $spanMidiInput.hidden = true;

})();

// Set the title and enable the DSP button
$buttonDsp.disabled = false;
document.title = name;
let sensorHandlersBound = false;

// Activate AudioContext and Sensors on user interaction
$buttonDsp.onclick = async () => {

    // Both started first, before anything is awaited: iOS only accepts the
    // sensor permission request and the context resume inside the user
    // activation, and some versions take any await as its end
    const permission = requestPermissions ? requestPermissions() : Promise.resolve();

    // iOS (Safari 16.4 and later): Web Audio's default "ambient" session is
    // muted by the ring/silent switch, "playback" and "play-and-record" are not
    if (navigator.audioSession) {
        const type = faustNode && faustNode.getNumInputs() > 0 ? "play-and-record" : "playback";
        try {
            if (navigator.audioSession.type !== type) navigator.audioSession.type = type;
        } catch (error) {
            console.warn(`Cannot set the audio session type to "${type}".`, error);
        }
    }

    // Activate or suspend the AudioContext: resumed from "suspended" and from
    // "interrupted", the non-standard state iOS leaves it in after a phone
    // call, Siri or the app going to the background
    let change = Promise.resolve();
    if (audioContext.state === "running") {
        $buttonDsp.textContent = "Suspended";
        change = audioContext.suspend();
    } else if (audioContext.state !== "closed") {
        $buttonDsp.textContent = "Running";
        change = audioContext.resume();
    }

    // Request permission for sensors
    await permission;

    // Activate sensor listeners
    if (!sensorHandlersBound && faustNode) {
        await faustNode.startSensors();
        sensorHandlersBound = true;
    }

    await change;
}
