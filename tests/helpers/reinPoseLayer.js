import { applyReinPose } from '../../src/rideRig/reinPose.js';

const KEYS = ['pelX', 'pelY', 'pelZ', 'pelPitch', 'pelYaw', 'pelRoll', 'spPitch', 'spYaw', 'spRoll', 'chPitch', 'chYaw', 'chRoll', 'nkPitch', 'hdPitch', 'hdYaw', 'hdRoll', 'shLp', 'shLr', 'shLy', 'elL', 'wrLp', 'wrLr', 'shRp', 'shRr', 'shRy', 'elR', 'wrRp', 'wrRr', 'breath', 'fLx', 'fLy', 'fLz', 'fRx', 'fRy', 'fRz', 'toeL', 'toeR', 'gndL', 'gndR'];

/** A pose layer with the rider's channel names, and a function that applies the rein stance. */
export function createReinPoseLayer() {
  const CH = {};
  KEYS.forEach((k, i) => (CH[k] = i));
  const layer = new Float32Array(KEYS.length);
  return { CH, layer, pose: (s) => (layer.fill(0), applyReinPose(layer, CH, s)) };
}
