in vec2 v_offset;
flat in vec3 v_colour;

out vec4 o_colour;

void main() {
  float distance2 = dot(v_offset, v_offset);
  float inside = max(1.0 - distance2, 0.0);
  // Falls quickly at first and then slowly, so that a glow has no visible rim.
  o_colour = vec4(v_colour * inside * inside / (1.0 + 14.0 * distance2), 0.0);
}
