// Per-frame hints from the viewer to the layers that cache work.
export const frameState = {
  // True while the page redraws the same place after a camera switch,
  // a resize or a menu. Direct calls to viewer.draw() never set it, so
  // scripted seeks keep their exact, history-free frames.
  held: false,
};
