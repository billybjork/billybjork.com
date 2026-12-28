/** What browsers call drawing WebGL on the processor, for want of graphics hardware they can use. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|swrast|basic render|software/i;

export function drawsInSoftware(gl: Pick<WebGLRenderingContext, 'getExtension' | 'getParameter' | 'RENDERER'>): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return SOFTWARE.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}
