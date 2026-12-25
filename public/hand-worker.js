// Finds hands in webcam frames on a background thread, so a slow frame never holds up the game.
// In: { frame, time }. Out: { ready } once, then { hands, ms } for every frame, or { error }.
// A classic worker (not a module): MediaPipe loads its engine with importScripts, which modules don't have.
const VISION = '/vendor/mediapipe';
const MODEL = '/models/hand_landmarker.task';
const LOOK_AGAIN = 500;     // ms between looks for a second hand while one hand is steering
const KEEP_BOTH = 1500;     // ms to keep looking for both hands after one of two drops out

// Looking for a second hand takes as long as following the first one, so one-hand steering gets a tracker
// that follows a single hand: about twice as fast.
let one, two, following = 0, lastLook = 0, lastBoth = -Infinity;

async function load() {
  const { FilesetResolver, HandLandmarker } = await import(`${VISION}/vision_bundle.mjs`);
  const fileset = await FilesetResolver.forVisionTasks(`${VISION}/wasm`);
  const create = (numHands) => HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' }, runningMode: 'VIDEO', numHands,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  // on the processor, so the graphics card is free to draw the game
  one = await create(1); two = await create(2);
  // the first run is slow while everything warms up, so do it now instead of in the race
  for (const tracker of [one, two]) tracker.detectForVideo(new ImageData(640, 480), performance.now());
}

function findHands(frame, time) {
  if (following === 1 && time - lastLook < LOOK_AGAIN && time - lastBoth > KEEP_BOTH) {
    const hands = one.detectForVideo(frame, time).landmarks;
    if (hands.length) return hands;
  }
  const hands = two.detectForVideo(frame, time).landmarks;
  lastLook = time; following = hands.length;
  if (following === 2) lastBoth = time;
  return hands;
}

const copy = new OffscreenCanvas(640, 480).getContext('2d', { willReadFrequently: true });
onmessage = ({ data: { frame, time } }) => {
  try {
    const start = performance.now();
    copy.drawImage(frame, 0, 0, 640, 480);
    const hands = findHands(copy.getImageData(0, 0, 640, 480), time); // the tracker reads plain pixels fastest
    postMessage({ hands, ms: performance.now() - start });
  } catch (e) { postMessage({ error: e.message }); } finally { frame.close(); }
};

load().then(() => postMessage({ ready: true }), (e) => postMessage({ error: e.message }));
