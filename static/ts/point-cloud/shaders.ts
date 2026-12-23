/** One vertex per point. Both passes run it, and must place every point identically. */
export const vertexShader = /* glsl */ `
uniform sampler2D atlas; // colour, with depth in alpha
uniform float frameIndex;
uniform vec2 atlasSize;
uniform vec2 frameSize;
uniform vec2 gradientStep;
uniform vec2 planeSize;
uniform float columns;
uniform float depthAmount;
uniform float depthPivot;
uniform float pointSize;
uniform float blendDepth;
uniform float cameraDistance;
uniform float edgeScatter;
uniform float edgeThreshold;
uniform float edgeTrim;
uniform float scatterBackBias;
uniform float scatterDepthBoost;
uniform float ambientWaveStrength;
uniform float ambientWaveFrequency;
uniform float ambientWaveSpeed;
uniform float ambientWaveDepthInfluence;
uniform float ambientWaveLateral;
uniform float time;
uniform float cornerRadius;
uniform bool inFront;
uniform int colorMode; // 0 = original, 1 = depth, 2 = surface direction

attribute vec2 pixelUV;

invariant gl_Position;

#ifndef DEPTH_PREPASS
varying vec3 vColor;
#endif

float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec2 getAtlasUV(vec2 localUV, float frame) {
    // Clamp to half-texel from edges to avoid bleeding into adjacent frames.
    vec2 halfTexel = vec2(0.5) / frameSize;
    vec2 clampedUV = clamp(localUV, halfTexel, vec2(1.0) - halfTexel);
    float col = mod(frame, columns);
    float row = floor(frame / columns);
    // localUV is generated in bottom-up space; atlas rows are top-down.
    // With texture.flipY = false, this matches the expected UV coordinate convention.
    vec2 flippedLocalUV = vec2(clampedUV.x, 1.0 - clampedUV.y);
    vec2 frameOffset = vec2(col * frameSize.x, row * frameSize.y);
    return (frameOffset + flippedLocalUV * frameSize) / atlasSize;
}

float sampleDepth(vec2 localUV) {
    return texture2D(atlas, getAtlasUV(localUV, frameIndex)).a;
}

#ifndef DEPTH_PREPASS
const vec3 VIRIDIS[8] = vec3[8](
    vec3(0.267, 0.004, 0.329),
    vec3(0.282, 0.140, 0.457),
    vec3(0.253, 0.265, 0.529),
    vec3(0.191, 0.407, 0.556),
    vec3(0.127, 0.566, 0.550),
    vec3(0.267, 0.678, 0.480),
    vec3(0.478, 0.761, 0.363),
    vec3(0.741, 0.843, 0.215)
);

vec3 viridis(float t) {
    float position = clamp(t, 0.0, 1.0) * 7.0;
    int index = min(int(position), 6);
    return mix(VIRIDIS[index], VIRIDIS[index + 1], position - float(index));
}

vec3 pointColor(vec3 color, float depth, vec2 gradient) {
    if (colorMode == 1) return viridis(depth);
    if (colorMode == 2) return normalize(vec3(-gradient * 10.0, 1.0)) * 0.5 + 0.5;
    return color;
}
#endif

void main() {
    vec4 texel = texture2D(atlas, getAtlasUV(pixelUV, frameIndex));
    float depth = texel.a;

    float depthL = sampleDepth(pixelUV + vec2(-gradientStep.x, 0.0));
    float depthR = sampleDepth(pixelUV + vec2(gradientStep.x, 0.0));
    float depthU = sampleDepth(pixelUV + vec2(0.0, -gradientStep.y));
    float depthD = sampleDepth(pixelUV + vec2(0.0, gradientStep.y));

    float gradX = (depthR - depthL) * 0.5;
    float gradY = (depthD - depthU) * 0.5;
    float gradMag = sqrt(gradX * gradX + gradY * gradY);

    float edgeFactor = smoothstep(edgeThreshold * 0.5, edgeThreshold, gradMag);
#ifndef DEPTH_PREPASS
    vColor = pointColor(texel.rgb, depth, vec2(gradX, gradY));
#endif

    vec3 pos;
    pos.x = (pixelUV.x - 0.5) * planeSize.x;
    pos.y = (pixelUV.y - 0.5) * planeSize.y;
    pos.z = (depth - depthPivot) * depthAmount;

    if (ambientWaveStrength > 0.0) {
        float waveTime = time * ambientWaveSpeed;
        float waveA = sin(pixelUV.x * ambientWaveFrequency + waveTime + depth * 2.3);
        float waveB = cos(pixelUV.y * ambientWaveFrequency * 0.82 - waveTime * 0.9 - depth * 1.6);
        float swirl = sin((pixelUV.x + pixelUV.y) * ambientWaveFrequency * 0.55 + waveTime * 0.6);
        float ripple = (waveA + waveB) * 0.35 + swirl * 0.3;

        float depthWeight = mix(0.85, 1.15, depth);
        float waveAmp = ambientWaveStrength * depthWeight;
        pos.x += waveB * waveAmp * ambientWaveLateral;
        pos.y += waveA * waveAmp * ambientWaveLateral * 0.78;
        pos.z += ripple * waveAmp * depthAmount * ambientWaveDepthInfluence;
    }

    if (edgeScatter > 0.0) {
        float frameSeed = frameIndex;
        float noiseX = hash(pixelUV + frameSeed * 0.1) * 2.0 - 1.0;
        float noiseY = hash(pixelUV.yx + frameSeed * 0.1 + 100.0) * 2.0 - 1.0;
        float noiseZ = hash(pixelUV * 2.0 + frameSeed * 0.1 + 200.0) * 2.0 - 1.0;

        float depthScatterFactor = mix(1.0, 0.4 + pow(depth, 1.45) * 1.9, scatterDepthBoost);
        float scatterAmount = edgeFactor * edgeScatter * depthScatterFactor;
        pos.x += noiseX * scatterAmount * 3.0;
        pos.y += noiseY * scatterAmount * 2.0;
        float depthZFactor = mix(1.0, 0.7 + pow(depth, 1.25) * 1.3, scatterDepthBoost);
        float zScatterScale = scatterAmount * depthAmount * depthZFactor;
        float randomZScatter = noiseZ * zScatterScale * 0.3 * (1.0 - scatterBackBias);
        float backwardBias = abs(noiseZ) * zScatterScale * 1.25 * scatterBackBias;
        pos.z += randomZScatter - backwardBias;
    }

    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPosition;

#ifdef DEPTH_PREPASS
    if (blendDepth > 0.0) {
        // Hide only what is further behind than this: the colour pass then blends neighbours on one surface.
        vec4 behind = projectionMatrix * vec4(mvPosition.xy, mvPosition.z - blendDepth, 1.0);
        gl_Position.z = behind.z / behind.w * gl_Position.w;
    }
#endif

    // The nearer half of the depth range, which no cloud at rest comes into.
    if (inFront) gl_Position.z = (gl_Position.z - gl_Position.w) * 0.5;

    gl_PointSize = pointSize * cameraDistance / -mvPosition.z;
    // Points on a depth edge belong to neither surface: they go, instead of trailing between the two.
    gl_PointSize *= 1.0 - edgeTrim * smoothstep(0.04, 0.1, gradMag);
    // GPUs draw a point smaller than a pixel as a whole one.
    if (gl_PointSize < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);

    if (cornerRadius > 0.0) {
        vec2 pastCorner = max(abs(pixelUV - 0.5) * planeSize - (planeSize * 0.5 - cornerRadius), 0.0);
        if (length(pastCorner) > cornerRadius) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    }
}
`;

export const fragmentShader = /* glsl */ `
uniform float opacity;
uniform float colorGain;
uniform float opacityBoost;

varying vec3 vColor;

void main() {
    float dist = length(gl_PointCoord - 0.5);
    float softness = exp(-dist * dist * 5.0);
    gl_FragColor = vec4(min(vColor * colorGain, vec3(1.0)), min(1.0, softness * opacity * opacityBoost));
}
`;

/** Writes depth only, so the soft points of the colour pass hide the ones behind them. */
export const depthPrepassFragmentShader = /* glsl */ `
uniform float opacity;
uniform float alphaClip;
uniform float prepassRadius;

void main() {
    // A round mask, not a threshold on the soft falloff, which would stipple and band.
    if (length(gl_PointCoord - 0.5) > prepassRadius || opacity < alphaClip) discard;
    gl_FragColor = vec4(1.0);
}
`;
