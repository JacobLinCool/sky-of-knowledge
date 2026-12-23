// The active slice of the event buffer. Shared by the flash cores and their glow.

layout(location = 0) in uint a_event;    // star in the low 24 bits, field above them
layout(location = 1) in float a_moment;  // playback years since the first year

uniform float u_now;              // same unit as a_moment
uniform float u_secondsPerYear;
uniform vec3 u_flashTiming;       // rise seconds, decay seconds, strength
uniform vec3 u_fieldPalette[32];
uniform bool u_flashInStarColour;

// Brightest exactly at the moment of the paper. It depends on the date alone, so playing backwards,
// jumping and pausing all give the same picture.
float envelope() {
  float age = (u_now - a_moment) * u_secondsPerYear;
  float t = age < 0.0 ? -age / u_flashTiming.x : age / u_flashTiming.y;
  float fall = max(1.0 - t, 0.0);
  return u_flashTiming.z * fall * fall;
}

int flashStar() {
  return int(a_event & 0xffffffu);
}

vec3 flashColour(uvec4 style) {
  return u_flashInStarColour || style.g >= STANCE_GROUP ? starColour(style)
                                                         : u_fieldPalette[a_event >> 24];
}
