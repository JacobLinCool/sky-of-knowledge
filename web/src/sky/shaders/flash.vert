flat out vec2 v_centre;
flat out float v_radius;
flat out vec3 v_colour;
flat out float v_exponent;
flat out float v_skirt;
flat out float v_cover;
flat out int v_star;

void main() {
  int star = flashStar();
  ivec2 texel = texelOf(star);
  vec4 place = texelFetch(u_positions, texel, 0);
  uvec4 style = texelFetch(u_styles, texel, 0);

  float strength = envelope() * tierVisibility(place.w, style.b);
  if (style.g == STANCE_DIM) strength *= 0.12;

  v_star = star;
  v_exponent = pointExponent(tierRadius(place.w), strength);
  v_skirt = 0.3;
  v_colour = flashColour(style);
  v_cover = strength;
  v_centre = toScreen(place.xyz);
  v_radius = tierRadius(place.w);
  gl_Position = strength > 0.0 ? toClip(v_centre) : OUTSIDE;
  gl_PointSize = 2.0 * v_radius + 2.0;
}
