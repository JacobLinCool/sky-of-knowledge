/** Small vector and quaternion helpers. Quaternions are [x, y, z, w] and turn camera space into sky space. */

export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

export const normalise = (a: Vec3): Vec3 => scale(a, 1 / length(a));

/** Angle between two unit vectors. Stays accurate for very small angles, unlike acos of the dot product. */
export const angleBetween = (a: Vec3, b: Vec3): number => Math.atan2(length(cross(a, b)), dot(a, b));

export function multiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function normaliseQuat(q: Quat): Quat {
  const k = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] * k, q[1] * k, q[2] * k, q[3] * k];
}

export const conjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function rotate(q: Quat, v: Vec3): Vec3 {
  const axis: Vec3 = [q[0], q[1], q[2]];
  const t = scale(cross(axis, v), 2);
  const u = cross(axis, t);
  return [v[0] + q[3] * t[0] + u[0], v[1] + q[3] * t[1] + u[1], v[2] + q[3] * t[2] + u[2]];
}

/** Rotation by `|vector|` radians about the direction of `vector`. */
export function fromRotationVector(vector: Vec3): Quat {
  const angle = length(vector);
  if (angle < 1e-12) return [0, 0, 0, 1];
  const k = Math.sin(angle / 2) / angle;
  return [vector[0] * k, vector[1] * k, vector[2] * k, Math.cos(angle / 2)];
}

/** The rotation vector of the shortest turn that takes unit vector `from` to unit vector `to`. */
export function turnBetween(from: Vec3, to: Vec3): Vec3 {
  const axis = cross(from, to);
  const sine = length(axis);
  if (sine < 1e-12) {
    if (dot(from, to) > 0) return [0, 0, 0];
    // Opposite directions: any axis at a right angle to `from` will do.
    const helper: Vec3 = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return scale(normalise(cross(from, helper)), Math.PI);
  }
  return scale(axis, Math.atan2(sine, dot(from, to)) / sine);
}
