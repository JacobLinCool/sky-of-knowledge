// The star itself. It reaches exactly zero at the radius that the layout keeps free, so every pixel shows
// one star at most.

flat in vec2 v_centre;
flat in float v_radius;
flat in vec3 v_colour;
flat in float v_exponent;  // sharpness of the bright point in the middle
flat in float v_skirt;     // share of the light that fills the rest of the radius
flat in float v_cover;     // how far this light replaces what the star showed before, 0 to 1
flat in int v_star;

uniform int u_write;  // 0: light, 1: star id, 2: one step of 1/255

out vec4 o_colour;

void main() {
  vec2 offset = (gl_FragCoord.xy - v_centre) / v_radius;
  float inside = 1.0 - dot(offset, offset);
  if (inside <= 0.0) discard;
  if (u_write == 1) {
    int id = v_star + 1;
    o_colour = vec4(id & 255, (id >> 8) & 255, (id >> 16) & 255, 255) / 255.0;
    return;
  }
  if (u_write == 2) {
    o_colour = vec4(1.0 / 255.0);
    return;
  }
  float point = pow(inside, v_exponent);
  float skirt = v_skirt * inside * inside * inside;
  // The middle is whiter than the edge, like an overexposed star.
  vec3 hot = mix(v_colour, vec3(max(v_colour.r, max(v_colour.g, v_colour.b))), 0.35 * point);
  // The square root spends the 8 bits of the target where the eye needs them.
  o_colour = vec4(sqrt(min(hot * mix(point, 1.0, skirt), 1.0)), 1.0) * v_cover;
}
