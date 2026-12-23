// Resting stars. One point per star, indexed by gl_VertexID.

uniform usampler2D u_counts;  // matching papers of the last years; the highest bit marks a first paper
uniform float u_rush;         // 0 while the view stands still, 1 while the sky rushes past

flat out vec2 v_centre;
flat out float v_radius;
flat out vec3 v_colour;
flat out float v_exponent;
flat out float v_skirt;
flat out float v_cover;
flat out int v_star;

// Compressed, so that one paper is still visible. The limit is far below the peak of a flash, so that the
// flashes of people with hundreds of papers stand out as well.
float restingBrightness(bool hasPapers, float recent) {
  if (!hasPapers) return 0.007;
  return clamp(0.45 * sqrt(recent / 60.0), 0.022, 0.5);
}

void main() {
  int star = gl_VertexID;
  ivec2 texel = texelOf(star);
  vec4 place = texelFetch(u_positions, texel, 0);
  uvec4 style = texelFetch(u_styles, texel, 0);
  uint counts = texelFetch(u_counts, texel, 0).r;
  bool hasPapers = (counts & 0x8000u) != 0u;
  float recent = float(counts & 0x7fffu);

  float brightness = restingBrightness(hasPapers, recent) * tierVisibility(place.w, style.b);
  if (style.g == STANCE_DIM) brightness *= 0.16;
  float inRush = 0.6;
  if (style.g >= STANCE_GROUP && hasPapers) {
    brightness = clamp(brightness * 2.0, recent > 0.5 ? 0.26 : 0.13, 0.7);
    inRush = 0.35;
  }
  // Bright stars that rush past make the points of the screen flash too, see fadeInRush.
  brightness *= mix(1.0, inRush, u_rush);
  if (style.b == EMPHASIS_LINKED) brightness = max(brightness, 0.45);

  v_star = star;
  v_exponent = pointExponent(tierRadius(place.w), brightness);
  v_skirt = 0.16 * brightness;
  v_cover = 1.0;
  v_colour = starColour(style) * brightness;
  v_centre = toScreen(place.xyz);
  v_radius = tierRadius(place.w);
  gl_Position = brightness > 0.0 ? toClip(v_centre) : OUTSIDE;
  gl_PointSize = 2.0 * v_radius + 2.0;
}
