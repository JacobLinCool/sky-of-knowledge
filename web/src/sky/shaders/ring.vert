// A thin ring around the selected star, and around its collaborators while they are too small to see.

layout(location = 0) in uint a_star;

uniform int u_selected;
uniform float u_steadyRadius;  // device pixels; larger stars need no ring

out vec2 v_offset;
flat out float v_ring;
flat out vec3 v_colour;

void main() {
  int star = int(a_star);
  ivec2 texel = texelOf(star);
  vec4 place = texelFetch(u_positions, texel, 0);
  float core = tierRadius(place.w);
  bool isSelected = star == u_selected;

  v_ring = (isSelected ? 6.0 : 2.2) * u_pixelRatio + core;
  v_colour = mix(starColour(texelFetch(u_styles, texel, 0)), vec3(1.0), 0.4) * (isSelected ? 0.8 : 0.22);
  float half_size = v_ring + 2.0 * u_pixelRatio;
  v_offset = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * half_size;
  gl_Position = isSelected || core < u_steadyRadius ? toClip(toScreen(place.xyz) + v_offset) : OUTSIDE;
}
