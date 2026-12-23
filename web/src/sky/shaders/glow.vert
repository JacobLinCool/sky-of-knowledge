uniform float u_glowPeak;  // luminance at the centre of one glow

out vec2 v_offset;
flat out vec3 v_colour;

void main() {
  int star = flashStar();
  ivec2 texel = texelOf(star);
  vec4 place = texelFetch(u_positions, texel, 0);
  uvec4 style = texelFetch(u_styles, texel, 0);

  float strength = envelope() * tierVisibility(place.w, style.b);
  if (style.g == STANCE_DIM) strength = 0.0;

  // Small stars glow less, or a crowded wide view would drown in fog.
  float core = tierRadius(place.w);
  strength *= mix(0.3, 1.0, smoothstep(1.0, 5.5, core / u_pixelRatio));

  vec3 colour = flashColour(style);
  colour = mix(colour, vec3(dot(colour, LUMINANCE)), 0.2);
  v_colour = colour / dot(colour, LUMINANCE) * u_glowPeak * strength;
  v_offset = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float radius = 6.0 * u_pixelRatio + 6.0 * core;
  gl_Position = strength > 0.002 ? toClip(toScreen(place.xyz) + v_offset * radius) : OUTSIDE;
}
