in vec2 v_offset;
flat in float v_ring;
flat in vec3 v_colour;

uniform float u_pixelRatio;

out vec4 o_colour;

void main() {
  float fromRing = abs(length(v_offset) - v_ring);
  float cover = clamp(0.5 * u_pixelRatio + 0.5 - fromRing, 0.0, 1.0);
  o_colour = vec4(v_colour * cover, 0.0);
}
