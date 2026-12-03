/**
 * Singleton Google MediaPipe HandLandmarker (@mediapipe/tasks-vision) engine
 * plus rotation- & aspect-corrected hands-free gesture classifier for FitDrop Live AR Studio.
 * Tuned for standing distance (1.2m–2.8m) and diverse hand sizes / body types.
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
              // Balanced confidence + Pose-wrist anchoring below eliminates background/phantom detections
              minHandDetectionConfidence: 0.5,
              minHandPresenceConfidence: 0.5,
              minTrackingConfidence: 0.45,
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
      console.warn('HandLandmarker unavailable:', err);
      handLoadPromise = null;
      return null;
    }
  })();

  return handLoadPromise;
}

/**
 * Aspect-corrected 2D distance (MediaPipe normalized x/y is in 16:9 video coordinates;
 * multiplying dx by videoAspect makes finger ratios accurate at any hand angle).
 */
const distAspect = (a, b, aspect) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

/**
 * Computes cosine of angle at joint B (between vectors BA and BC) in aspect-corrected space.
 * Straight finger -> cos close to -1 (angle ~180°); curled finger -> cos closer to +1.
 */
function jointStraightness(a, b, c, aspect) {
  const bax = (a.x - b.x) * aspect;
  const bay = a.y - b.y;
  const bcx = (c.x - b.x) * aspect;
  const bcy = c.y - b.y;
  const lenA = Math.hypot(bax, bay);
  const lenC = Math.hypot(bcx, bcy);
  if (lenA < 1e-5 || lenC < 1e-5) return 0;
  // Returns -1 (completely straight) to +1 (folded back)
  return (bax * bcx + bay * bcy) / (lenA * lenC);
}

function isFingerExtended(lm, tipIdx, dipIdx, pipIdx, mcpIdx, aspect) {
  const wrist = lm[0];
  const tipD = distAspect(lm[tipIdx], wrist, aspect);
  const pipD = distAspect(lm[pipIdx], wrist, aspect);
  const mcpD = distAspect(lm[mcpIdx], wrist, aspect);
  const pipStraight = jointStraightness(lm[mcpIdx], lm[pipIdx], lm[tipIdx], aspect);
  // Passes if clearly reaching beyond PIP & MCP OR straight joint geometry
  return (
    (tipD > pipD * 1.05 && tipD > mcpD * 1.14) ||
    (pipStraight < -0.55 && tipD > pipD * 1.02)
  );
}

function isFingerCurled(lm, tipIdx, pipIdx, mcpIdx, aspect) {
  const wrist = lm[0];
  const tipD = distAspect(lm[tipIdx], wrist, aspect);
  const pipD = distAspect(lm[pipIdx], wrist, aspect);
  const mcpD = distAspect(lm[mcpIdx], wrist, aspect);
  const pipBend = jointStraightness(lm[mcpIdx], lm[pipIdx], lm[tipIdx], aspect);
  return tipD < pipD * 1.08 || tipD < mcpD * 1.12 || pipBend > -0.15;
}

/**
 * Classifies hands-free studio gestures from MediaPipe HandLandmarker + Pose landmarks.
 * Note: Raw video x=0 is mirrored screen-RIGHT (user's physical right hand),
 * and raw video x=1 is mirrored screen-LEFT (user's physical left hand).
 *
 * Returns null or:
 *  - { type: 'peace', label: 'PEACE SIGN • 3S CAPTURE', holdMs: 950 }
 *  - { type: 'color', label: 'THUMBS UP • NEXT COLOR', holdMs: 700 }
 *  - { type: 'next',  label: 'RIGHT PALM • NEXT TEE', holdMs: 700 }
 *  - { type: 'prev',  label: 'LEFT PALM • PREV TEE', holdMs: 700 }
 */
export function classifyStudioGesture(handResult, poseLandmarks, videoAspect = 16 / 9) {
  const rawHands = handResult?.landmarks || [];
  const rawHandedness = handResult?.handedness || [];
  if (rawHands.length === 0) return null;

  const leftShoulder = poseLandmarks?.[11];
  const rightShoulder = poseLandmarks?.[12];
  const leftWrist = poseLandmarks?.[15];
  const rightWrist = poseLandmarks?.[16];
  const leftHip = poseLandmarks?.[23];
  const rightHip = poseLandmarks?.[24];

  const shoulderY =
    leftShoulder && rightShoulder
      ? (leftShoulder.y + rightShoulder.y) * 0.5
      : 0.42;
  const shoulderMidX =
    leftShoulder && rightShoulder
      ? (leftShoulder.x + rightShoulder.x) * 0.5
      : 0.5;
  const torsoH =
    leftHip && rightHip && leftShoulder && rightShoulder
      ? Math.max(0.16, (leftHip.y + rightHip.y) * 0.5 - shoulderY)
      : 0.3;

  // Filter out phantom/background hand detections and hands resting down at the user's sides:
  // Every valid gesture hand must (1) have confident handedness, (2) be lifted above mid-torso,
  // and (3) match the user's actual Pose left/right wrist when Pose is tracking!
  const activeHeightCutoff = shoulderY + torsoH * 0.45;
  const wristMatchRadius = torsoH * 0.65;

  const hands = [];
  for (let i = 0; i < rawHands.length; i++) {
    const lm = rawHands[i];
    if (!lm || lm.length < 21) continue;

    // 1. Reject weak/hallucinated hand detections (curtains, hanging clothes, face)
    const handScore = rawHandedness[i]?.[0]?.score ?? 1;
    if (handScore < 0.55) continue;

    const handWrist = lm[0];

    // 2. Hand must actually be lifted (not hanging down by hips/waist)
    if (handWrist.y > activeHeightCutoff && lm[9].y > activeHeightCutoff) continue;

    // 3. Cross-verify against Pose wrists so background objects never trigger gestures
    if (leftWrist && rightWrist) {
      const dLeft = distAspect(handWrist, leftWrist, videoAspect);
      const dRight = distAspect(handWrist, rightWrist, videoAspect);
      const nearLeft = (leftWrist.visibility ?? 1) > 0.35 && dLeft < wristMatchRadius;
      const nearRight = (rightWrist.visibility ?? 1) > 0.35 && dRight < wristMatchRadius;
      if (!nearLeft && !nearRight) continue;

      // Also verify the matched real Pose wrist is lifted above lower torso
      const matchedPoseWrist = dRight <= dLeft ? rightWrist : leftWrist;
      if (matchedPoseWrist.y > shoulderY + torsoH * 0.55) continue;

      hands.push({
        lm,
        side: dRight <= dLeft ? 'right' : 'left',
      });
    } else {
      hands.push({
        lm,
        side: handWrist.x < shoulderMidX ? 'right' : 'left',
      });
    }
  }

  if (hands.length === 0) return null;

  // 1. Highest priority: Peace Sign (✌️) on either hand -> 3-2-1 Look Card Capture
  for (const { lm } of hands) {
    const indexUp = isFingerExtended(lm, 8, 7, 6, 5, videoAspect);
    const middleUp = isFingerExtended(lm, 12, 11, 10, 9, videoAspect);
    const ringCurled = isFingerCurled(lm, 16, 14, 13, videoAspect);
    const pinkyCurled = isFingerCurled(lm, 20, 18, 17, videoAspect);

    if (indexUp && middleUp && ringCurled && pinkyCurled) {
      const knuckleSpan = Math.max(0.01, distAspect(lm[5], lm[9], videoAspect));
      const vSpread = distAspect(lm[8], lm[12], videoAspect);
      if (vSpread > knuckleSpan * 0.55 && lm[8].y < lm[5].y && lm[12].y < lm[9].y) {
        return {
          type: 'peace',
          label: 'PEACE SIGN • CAPTURE',
          holdMs: 950,
        };
      }
    }
  }

  // 2. Thumbs Up (👍) on either hand -> Cycle Color Variant
  // Works reliably for sideways, angled, or front-facing fists across all hand sizes.
  for (const { lm } of hands) {
    const indexUp = isFingerExtended(lm, 8, 7, 6, 5, videoAspect);
    const middleUp = isFingerExtended(lm, 12, 11, 10, 9, videoAspect);
    const ringUp = isFingerExtended(lm, 16, 15, 14, 13, videoAspect);
    const pinkyUp = isFingerExtended(lm, 20, 19, 18, 17, videoAspect);

    const curledCount =
      (isFingerCurled(lm, 8, 6, 5, videoAspect) ? 1 : 0) +
      (isFingerCurled(lm, 12, 10, 9, videoAspect) ? 1 : 0) +
      (isFingerCurled(lm, 16, 14, 13, videoAspect) ? 1 : 0) +
      (isFingerCurled(lm, 20, 18, 17, videoAspect) ? 1 : 0);

    // Fist closed: at least 3 fingers curled and neither index nor middle standing tall
    if (curledCount >= 3 && !indexUp && !middleUp && !(ringUp && pinkyUp)) {
      const palmScale = Math.max(0.025, distAspect(lm[0], lm[9], videoAspect));
      const thumbTip = lm[4];
      const thumbIp = lm[3];
      const thumbMcp = lm[2];
      const indexMcp = lm[5];
      const middleMcp = lm[9];

      const highestFingerRef = Math.min(indexMcp.y, middleMcp.y, lm[6].y);
      const thumbPointingUp =
        thumbTip.y < thumbIp.y - palmScale * 0.03 &&
        thumbIp.y < thumbMcp.y + palmScale * 0.04 &&
        thumbTip.y < highestFingerRef - palmScale * 0.03;
      const thumbLength = distAspect(thumbTip, thumbMcp, videoAspect);
      const thumbClearOfPalm = distAspect(thumbTip, indexMcp, videoAspect) > palmScale * 0.32;

      if (thumbPointingUp && thumbLength > palmScale * 0.28 && thumbClearOfPalm) {
        return {
          type: 'color',
          label: 'THUMBS UP • NEXT COLOR',
          holdMs: 700,
        };
      }
    }
  }

  // 3. Intentional Open Palm (Right = Next, Left = Previous) OR Horizontal Point
  // Accepts chest-to-above-shoulder height so taller/shorter users don't have to over-reach.
  let detectedRight = false;
  let detectedLeft = false;

  for (const { lm, side } of hands) {
    const wrist = lm[0];
    const indexUp = isFingerExtended(lm, 8, 7, 6, 5, videoAspect);
    const middleUp = isFingerExtended(lm, 12, 11, 10, 9, videoAspect);
    const ringUp = isFingerExtended(lm, 16, 15, 14, 13, videoAspect);
    const pinkyUp = isFingerExtended(lm, 20, 19, 18, 17, videoAspect);

    // Point Right / Left (index extended, middle & ring curled, clear horizontal point)
    if (indexUp && !middleUp && !ringUp && !pinkyUp) {
      const dx = (lm[8].x - lm[5].x) * videoAspect;
      const dy = Math.abs(lm[8].y - lm[5].y);
      const palmScale = Math.max(0.025, distAspect(lm[0], lm[9], videoAspect));
      if (Math.abs(dx) > palmScale * 0.55 && Math.abs(dx) > dy * 1.15) {
        if (dx < 0) {
          return { type: 'next', label: 'POINT RIGHT • NEXT TEE', holdMs: 700 };
        }
        return { type: 'prev', label: 'POINT LEFT • PREV TEE', holdMs: 700 };
      }
    }

    // Intentional Open Palm:
    // At least 3 of 4 fingers extended (including index + middle + at least ring or pinky, so it's never Peace Sign)
    // AND fingers clearly pointing upward (tips above knuckles and above wrist)
    const extendedCount =
      (indexUp ? 1 : 0) + (middleUp ? 1 : 0) + (ringUp ? 1 : 0) + (pinkyUp ? 1 : 0);
    const tipsAboveKnuckles =
      (lm[8].y < lm[5].y ? 1 : 0) +
      (lm[12].y < lm[9].y ? 1 : 0) +
      (lm[16].y < lm[13].y ? 1 : 0) +
      (lm[20].y < lm[17].y ? 1 : 0);

    const openPalm =
      extendedCount >= 3 &&
      (ringUp || pinkyUp) &&
      tipsAboveKnuckles >= 3 &&
      lm[12].y < wrist.y - 0.03;

    // Comfortable height zone: anywhere from upper chest up above head (fingertips above mid-chest)
    const inActiveZone = lm[12].y < shoulderY + torsoH * 0.32;

    if (openPalm && inActiveZone) {
      if (side === 'right') {
        detectedRight = true;
      } else {
        detectedLeft = true;
      }
    }
  }

  if (detectedRight && !detectedLeft) {
    return { type: 'next', label: 'RIGHT PALM • NEXT TEE', holdMs: 700 };
  }
  if (detectedLeft && !detectedRight) {
    return { type: 'prev', label: 'LEFT PALM • PREV TEE', holdMs: 700 };
  }

  return null;
}
