function imageSource(node) {
  const copy = node.cloneNode(true);
  const originals = [node, ...node.querySelectorAll('*')],
    clones = [copy, ...copy.querySelectorAll('*')];
  // Freeze styles and mutable form values. Do not serialize live scripts or handlers.
  for (let i = 0; i < originals.length; i++) {
    const src = originals[i],
      dst = clones[i];
    if (!dst.style) continue;
    const style = getComputedStyle(src);
    for (const prop of [
      'font-family',
      'font-size',
      'font-weight',
      'font-style',
      'color',
      'line-height',
      'text-align',
      'letter-spacing',
      'white-space',
      'fill',
      'stroke',
      'stroke-width',
      'text-anchor',
      'opacity',
      'background-color',
      'border-radius',
      'padding',
      'margin',
      'gap',
      'box-sizing',
      'display',
      'flex',
      'flex-direction',
      'flex-wrap',
      'grid-column',
      'grid-row',
      'border',
      'box-shadow',
      'align-items',
      'justify-content',
      'grid-template-columns',
      'width',
      'height',
      'max-width',
      'position',
      'overflow',
      'transform-origin',
      'accent-color',
    ]) {
      const val = style.getPropertyValue(prop);
      if (val && !val.includes('url(')) dst.style.setProperty(prop, val);
    }
    for (const attr of Array.from(dst.attributes)) {
      if (/^on/i.test(attr.name)) dst.removeAttribute(attr.name);
    }
    if (src.localName === 'input') {
      dst.setAttribute('value', src.value);
      dst.toggleAttribute('checked', src.checked);
    } else if (src.localName === 'textarea') dst.textContent = src.value;
    else if (src.localName === 'option') dst.toggleAttribute('selected', src.selected);
    else if (src.localName === 'canvas') {
      const img = document.createElement('img');
      img.src = src.toDataURL();
      img.style.cssText = dst.style.cssText;
      dst.replaceWith(img);
    }
  }
  copy.querySelectorAll('script,style,iframe,link,object,embed').forEach((el) => el.remove());
  return new XMLSerializer().serializeToString(copy);
}
async function png(root) {
  const width = Math.ceil(root.offsetWidth),
    height = Math.ceil(root.offsetHeight);
  if (!height || !width || height > 6000) throw Error();
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '"><foreignObject x="0" y="0" width="100%" height="100%">' +
    imageSource(root) +
    '</foreignObject></svg>';
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement('canvas'),
    scale = Math.min(2, 4096 / Math.max(width, height));
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error())), 'image/png'),
  );
}

export { imageSource, png };
