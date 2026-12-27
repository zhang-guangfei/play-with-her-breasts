// Only data is imported by project/card parsers. No WebGL context is needed.
const renderStyles=Object.freeze({svs:'SVS',mtoon:'MToon'});
const normalizeRenderStyle=style=>['studio','cel','pbr'].includes(style)?'svs':style;

export { normalizeRenderStyle, renderStyles };
