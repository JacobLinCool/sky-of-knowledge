/** Measures how long the GPU works on each frame, where the browser allows it (desktop Chrome does). */
export class GpuTimer {
  private readonly extension: { TIME_ELAPSED_EXT: GLenum; GPU_DISJOINT_EXT: GLenum } | null;
  private readonly waiting: WebGLQuery[] = [];

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly onResult: (milliseconds: number) => void,
  ) {
    this.extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  get available(): boolean {
    return this.extension !== null;
  }

  /** Runs `draw` and reports its GPU time a few frames later. */
  measure(draw: () => void): void {
    if (!this.extension) {
      draw();
      return;
    }
    const { gl } = this;
    this.collect(this.extension);
    const query = gl.createQuery();
    gl.beginQuery(this.extension.TIME_ELAPSED_EXT, query);
    draw();
    gl.endQuery(this.extension.TIME_ELAPSED_EXT);
    this.waiting.push(query);
  }

  private collect({ GPU_DISJOINT_EXT }: { GPU_DISJOINT_EXT: GLenum }): void {
    const { gl } = this;
    while (this.waiting.length > 0) {
      const query = this.waiting[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return;
      // Set when something disturbed the measurement, such as a change of the GPU clock.
      const isValid = !gl.getParameter(GPU_DISJOINT_EXT);
      if (isValid) this.onResult(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(query);
      this.waiting.shift();
    }
  }
}
