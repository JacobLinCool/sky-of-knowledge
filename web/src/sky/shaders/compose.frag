uniform sampler2D u_core;
uniform sampler2D u_glow;
uniform vec2 u_viewport;
uniform float u_glowLimit;
uniform vec3 u_background;

out vec4 o_colour;

// Approaches the limit but never reaches it, however many glows lie on top of each other.
vec3 compressGlow(vec3 glow) {
  float luminance = dot(glow, LUMINANCE);
  if (luminance <= 0.0) return vec3(0.0);
  return glow * (u_glowLimit * (1.0 - exp(-luminance / u_glowLimit)) / luminance);
}

vec3 encodeSrgb(vec3 linear) {
  return mix(12.92 * linear, 1.055 * pow(linear, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, linear));
}

// A fixed pattern hides the steps between the 8-bit levels of the soft glows. It does not change over
// time, so the same date always gives the same pixels.
float dither(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715)))) - 0.5;
}

void main() {
  vec3 core = texelFetch(u_core, ivec2(gl_FragCoord.xy), 0).rgb;
  vec3 glow = compressGlow(texture(u_glow, gl_FragCoord.xy / u_viewport).rgb);
  vec3 light = min(u_background + core * core + glow, 1.0);
  o_colour = vec4(encodeSrgb(light) + dither(gl_FragCoord.xy) / 255.0, 1.0);
}
