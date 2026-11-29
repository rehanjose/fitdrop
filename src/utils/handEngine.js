/**
 * Singleton Google MediaPipe HandLandmarker (@mediapipe/tasks-vision) engine
 * plus hands-free gesture classifier for FitDrop Live AR Studio.
 */

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

let handLandmarkerInstance = null;
let handLoadPromise = null;

export async function preloadHandLandmarker() {
  if (handLandmarkerInstance) return handLandmarkerInstance;
  if (handLoadPromise) return handLoadPromise;

  handLoadPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks('/wasm');
      const modelCandidates = [
        '/models/hand_landmarker.task',
        'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
      ];

      let lastErr = null;
      for (const modelAssetPath of modelCandidates) {
        for (const delegate of ['GPU', 'CPU']) {
          try {
            handLandmarkerInstance = await HandLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath,
                delegate,
              },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.52,
              minHandPresenceConfidence: 0.52,
              minTrackingConfidence: 0.48,
            });
            break;
          } catch (err) {
            lastErr = err;
            console.warn(`HandLandmarker init failed (${modelAssetPath}, ${delegate}):`, err);
          }
        }
        if (handLandmarkerInstance) break;
      }

      if (!handLandmarkerInstance) {
        throw lastErr || new Error('Failed to initialize HandLandmarker');
      }
      return handLandmarkerInstance;
    } catch (err) {
      console.warn('HandLandmarker unavailable (falling back to pose-only gestures):', err);
      handLoadPromise = null;
      return null;
    }
  })();

  return handLoadPromise;
}

const dist2D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function isFingerExtended(lm, tipIdx, pipIdx, mcpIdx) {
  const wrist = lm[0];
  const tipD = dist2D(lm[tipIdx], wrist);
  const pipD = dist2D(lm[pipIdx], wrist);
  const mcpD = dist2D(lm[mcpIdx], wrist);
  return tipD > pipD * 1.12 && tipD > mcpD * 1.28;
}

function isFingerCurled(lm, tipIdx, pipIdx) {
  const wrist = lm[0];
  return dist2D(lm[tipIdx], wrist) < dist2D(lm[pipIdx], wrist) * 1.1;
}

/**
 * Classifies hands-free studio gestures from MediaPipe HandLandmarker + Pose landmarks.
 * Note: Raw video x=0 is mirrored screen-RIGHT (user's physical right hand),
 * and raw video x=1 is mirrored screen-LEFT (user's physical left hand).
 *
 * Returns null or:
 *  - { type: 'peace', label: 'PEACE SIGN • 3S CAPTURE', holdMs: 1000 }
 *  - { type: 'color', label: 'THUMBS UP • NEXT COLOR', holdMs: 800 }
 *  - { type: 'next',  label: 'NEXT TEE', holdMs: 800 }
 *  - { type: 'prev',  label: 'PREVIOUS TEE', holdMs: 800 }
 */
export function classifyStudioGesture(handResult, poseLandmarks) {
  const hands = handResult?.landmarks || [];

  const leftShoulder = poseLandmarks?.[11];
  const rightShoulder = poseLandmarks?.[12];
  const shoulderY =
    leftShoulder && rightShoulder
      ? (leftShoulder.y + rightShoulder.y) * 0.5
      : 0.45;
  const shoulderMidX =
    leftShoulder && rightShoulder
      ? (leftShoulder.x + rightShoulder.x) * 0.5
      : 0.5;

  // 1. Highest priority: Peace Sign (✌️) on either hand -> 3-2-1 Look Card Capture
  for (const lm of hands) {
    if (!lm || lm.length < 21) continue;
    const indexUp = isFingerExtended(lm, 8, 6, 5);
    const middleUp = isFingerExtended(lm, 12, 10, 9);
    const ringCurled = isFingerCurled(lm, 16, 14);
    const pinkyCurled = isFingerCurled(lm, 20, 18);

    if (indexUp && middleUp && ringCurled && pinkyCurled) {
      const knuckleSpan = Math.max(0.01, dist2D(lm[5], lm[9]));
      const vSpread = dist2D(lm[8], lm[12]);
      // Ensure index & middle tips are upright & visibly separated in a V-sign
      if (vSpread > knuckleSpan * 0.65 && lm[8].y < lm[5].y && lm[12].y < lm[9].y) {
        return {
          type: 'peace',
          label: 'PEACE SIGN • CAPTURE',
          holdMs: 1000,
        };
      }
    }
  }

  // 1b. Thumbs Up (👍) on either hand -> Cycle Color Variant
  for (const lm of hands) {
    if (!lm || lm.length < 21) continue;
    const indexCurled = isFingerCurled(lm, 8, 6);
    const middleCurled = isFingerCurled(lm, 12, 10);
    const ringCurled = isFingerCurled(lm, 16, 14);
    const pinkyCurled = isFingerCurled(lm, 20, 18);

    if (indexCurled && middleCurled && ringCurled && pinkyCurled) {
      const palmScale = Math.max(0.02, dist2D(lm[0], lm[9]));
      const thumbTip = lm[4];
      const thumbIp = lm[3];
      const thumbMcp = lm[2];
      const indexMcp = lm[5];

      const thumbPointingUp =
        thumbTip.y < thumbIp.y - palmScale * 0.08 &&
        thumbIp.y < thumbMcp.y &&
        thumbTip.y < indexMcp.y - palmScale * 0.12;
      const thumbExtended = dist2D(thumbTip, lm[17]) > dist2D(thumbMcp, lm[17]) * 1.12;

      if (thumbPointingUp && thumbExtended) {
        return {
          type: 'color',
          label: 'THUMBS UP • NEXT COLOR',
          holdMs: 800,
        };
      }
    }
  }

  // 2. HandLandmarker ONLY: Intentional Open Palm raised above shoulder OR Point Left/Right
  // (No pose-only wrist fallback, so casually raising a hand never misfires!)
  let detectedRight = false;
  let detectedLeft = false;

  for (const lm of hands) {
    if (!lm || lm.length < 21) continue;
    const wrist = lm[0];
    const indexUp = isFingerExtended(lm, 8, 6, 5);
    const middleUp = isFingerExtended(lm, 12, 10, 9);
    const ringUp = isFingerExtended(lm, 16, 14, 13);
    const pinkyUp = isFingerExtended(lm, 20, 18, 17);

    // Point Right / Left (index extended, other 3 curled, clear horizontal point)
    if (indexUp && !middleUp && !ringUp && !pinkyUp) {
      const dx = lm[8].x - lm[5].x;
      const dy = Math.abs(lm[8].y - lm[5].y);
      if (Math.abs(dx) > 0.055 && Math.abs(dx) > dy * 1.25) {
        // Mirrored video: dx < 0 points to user's right (screen-right) -> NEXT
        if (dx < 0) {
          return { type: 'next', label: 'POINT RIGHT • NEXT TEE', holdMs: 800 };
        }
        return { type: 'prev', label: 'POINT LEFT • PREV TEE', holdMs: 800 };
      }
    }

    // Intentional Open Palm: all 4 fingers clearly extended & upright (tips well above knuckles)
    // AND hand raised above shoulder level
    const palmUpright =
      lm[8].y < lm[5].y &&
      lm[12].y < lm[9].y &&
      lm[16].y < lm[13].y &&
      lm[20].y < lm[17].y;
    const openPalm = indexUp && middleUp && ringUp && pinkyUp && palmUpright;

    if (openPalm && wrist.y < shoulderY + 0.02) {
      // Raw video x < shoulderMidX is screen-right (user's physical right hand)
      if (wrist.x < shoulderMidX) {
        detectedRight = true;
      } else {
        detectedLeft = true;
      }
    }
  }

  if (detectedRight && !detectedLeft) {
    return { type: 'next', label: 'RIGHT PALM • NEXT TEE', holdMs: 800 };
  }
  if (detectedLeft && !detectedRight) {
    return { type: 'prev', label: 'LEFT PALM • PREV TEE', holdMs: 800 };
  }

  return null;
}
