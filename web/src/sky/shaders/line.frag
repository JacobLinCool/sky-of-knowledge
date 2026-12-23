in float v_side;
in float v_ahead;
flat in float v_halfWidth;
flat in float v_alpha;
flat in vec3 v_colour;
flat in vec3 v_fromStar;
flat in vec3 v_toStar;

uniform float u_pixelRatio;

out vec4 o_colour;

float clearOf(vec3 star) {
  return smoothstep(1.0, 7.0, (distance(gl_FragCoord.xy, star.xy) - star.z) / u_pixelRatio);
}

void main() {
  float cover = clamp(v_halfWidth + 0.5 - abs(v_side), 0.0, 1.0);
  float alpha = v_alpha * v_ahead * cover * clearOf(v_fromStar) * clearOf(v_toStar);
  o_colour = vec4(v_colour * alpha, 0.0);
}
