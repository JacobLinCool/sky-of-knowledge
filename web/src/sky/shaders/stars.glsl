// Shared by every vertex shader that places something at a star.

const float GUARD = 64.0;
const int TEXTURE_WIDTH_BITS = 10;
const uint STANCE_DIM = 0u;
const uint STANCE_GROUP = 2u;
const uint EMPHASIS_LINKED = 2u;

uniform sampler2D u_positions;  // xyz: unit vector, w: 1 for the bright tier
uniform usampler2D u_styles;    // r: colour index, g: stance, b: emphasis, 0 for none
uniform mat3 u_view;            // sky to camera
uniform vec2 u_viewport;        // device pixels
uniform float u_scale;          // device pixels per radian at the screen centre
uniform float u_pixelRatio;
uniform vec2 u_tierRadius;      // device pixels: faint, bright
uniform float u_faintVisibility;
uniform vec3 u_starPalette[32];
uniform vec3 u_groupPalette[5];

ivec2 texelOf(int star) {
  return ivec2(star & ((1 << TEXTURE_WIDTH_BITS) - 1), star >> TEXTURE_WIDTH_BITS);
}

// Stereographic projection: circles stay circles, and nothing on screen is drawn at a smaller scale
// than the centre. A core sized with the centre scale therefore can never reach its neighbour.
vec2 toScreen(vec3 direction) {
  vec3 c = u_view * direction;
  return 0.5 * u_viewport + 2.0 * u_scale * c.xy / max(1.0 - c.z, 1e-4);
}

// The GL viewport is larger than the target by GUARD on each side. GL drops a point as soon as its
// centre leaves the viewport, which would make stars at the screen edge vanish while half visible.
vec4 toClip(vec2 screen) {
  return vec4((screen + GUARD) / (u_viewport + 2.0 * GUARD) * 2.0 - 1.0, 0.0, 1.0);
}

const vec4 OUTSIDE = vec4(2.0, 2.0, 2.0, 1.0);

float tierRadius(float tier) {
  return tier > 0.5 ? u_tierRadius.y : u_tierRadius.x;
}

float tierVisibility(float tier, uint emphasis) {
  return tier > 0.5 || emphasis > 0u ? 1.0 : u_faintVisibility;
}

vec3 starColour(uvec4 style) {
  return style.g >= STANCE_GROUP ? u_groupPalette[style.g - STANCE_GROUP] : u_starPalette[style.r];
}

// Width of the bright point inside a core, as the exponent that core.frag uses. Brighter light gives a
// wider point, as in a photograph of the sky, but never a flat disc.
float pointExponent(float radius, float brightness) {
  float halfWidth = mix(0.75, 2.0, pow(brightness, 0.6)) * mix(1.0, u_pixelRatio, 0.55);
  return max(2.0, 0.693 * radius * radius / (halfWidth * halfWidth));
}
