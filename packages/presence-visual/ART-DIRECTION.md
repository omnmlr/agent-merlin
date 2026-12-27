# Lumen / living intelligence art direction

A sculpture of translucent folded silk, anchored in a low point of light. Three asymmetric ribbons coil at different depths; their fine fibres and dust flow along the fold rather than orbiting a ball. Wide, very thin lateral wisps connect the knot to an expanded hero surface. Silver-white rim light, ice / muted violet interiors, transparent background and deep negative space. Compact mode (40–88 CSS px) uses a simplified, high-contrast small sculptural mark with no lateral wisps, not a permanent conversation bar. No sphere, generic gradient blob, unlicensed textures or external media. The Aurora concept is a conceptual inspiration, not an embedded raster asset.

Motion: idle = subtle breathing; listening = attentively upright with optional actual level; working = wider unspooling folds; approval = restrained near-still amber trace. The renderer never infers work or accesses microphone/agent state; only an authoritative host supplies states. No mock thinking steps.

Implementation: original parametric spline strips and twisted curved cross sections, custom WebGL2 vertex/fragment pair, directed procedural particle flow and thin-film-like rim/specular approximation. Transparent canvas and CPU Canvas2D fallback from same geometry; bounded sizes/density, static reduced-motion, no offscreen animation. No runtime dependency, downloaded/embedded asset or copied reference code.

Reviewed conceptually:
- [Three.js MIT license](https://github.com/mrdoob/three.js/blob/dev/LICENSE), [custom particle attributes](https://threejs.org/examples/#webgl_buffergeometry_custom_attributes_particles), [point billboards](https://threejs.org/examples/webgl_points_billboards).
- [Codrops Animated 3D Ribbons](https://tympanus.net/codrops/2021/11/29/animated-3d-ribbons-with-three-js/), [interactive particles](https://tympanus.net/codrops/2019/01/17/interactive-particles-with-three-js/). Conceptual geometry/shader reading only.
- [OGL minimal WebGL library](https://github.com/oframe/ogl), [React Three Fiber MIT license](https://github.com/pmndrs/react-three-fiber/blob/master/LICENSE): alternatives considered, not dependencies. No third-party code/assets used. Native GL allows one shader, fixed packed vertex buffers and four draw passes without a general scene engine.
