#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

// Colours are linear light until compose.frag, except inside the core target (see encodeCore).
const vec3 LUMINANCE = vec3(0.2126, 0.7152, 0.0722);
