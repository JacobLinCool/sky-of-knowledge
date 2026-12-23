// Great-circle arcs from the selected star to its collaborators. One instance per arc.

layout(location = 0) in uint a_star;
layout(location = 1) in float a_strength;  // 0 to 1

uniform int u_selected;
uniform int u_segments;

out float v_side;
out float v_ahead;
flat out float v_halfWidth;
flat out float v_alpha;
flat out vec3 v_colour;
// The stars at both ends, which the line leaves free: centre and radius.
flat out vec3 v_fromStar;
flat out vec3 v_toStar;

vec3 alongArc(vec3 from, vec3 to, float t) {
  // The straight-line distance stays accurate for tiny angles, where the dot product does not.
  float angle = 2.0 * asin(min(0.5 * distance(from, to), 1.0));
  if (angle < 1e-3) return normalize(mix(from, to, t));
  return normalize(sin((1.0 - t) * angle) * from + sin(t * angle) * to);
}

void main() {
  ivec2 fromTexel = texelOf(u_selected);
  ivec2 toTexel = texelOf(int(a_star));
  vec4 from = texelFetch(u_positions, fromTexel, 0);
  vec4 to = texelFetch(u_positions, toTexel, 0);

  float t = float(gl_VertexID >> 1) / float(u_segments);
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec3 direction = alongArc(from.xyz, to.xyz, t);
  vec2 here = toScreen(direction);
  vec2 before = toScreen(alongArc(from.xyz, to.xyz, t - 0.01));
  vec2 after = toScreen(alongArc(from.xyz, to.xyz, t + 0.01));
  vec2 along = normalize(after - before + vec2(1e-6, 0.0));

  v_halfWidth = mix(0.35, 0.7, a_strength) * u_pixelRatio;
  float reach = v_halfWidth + 1.0;
  v_side = side * reach;
  v_colour = starColour(texelFetch(u_styles, toTexel, 0));

  v_alpha = mix(0.12, 0.42, a_strength);
  v_fromStar = vec3(toScreen(from.xyz), tierRadius(from.w));
  v_toStar = vec3(toScreen(to.xyz), tierRadius(to.w));
  // Fade out before the far side of the sky, where the projection runs off to infinity.
  v_ahead = smoothstep(-0.9, -0.5, -(u_view * direction).z);
  gl_Position = toClip(here + vec2(-along.y, along.x) * v_side);
}
