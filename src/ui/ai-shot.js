// 把一段页面内容画成 PNG：连同所需样式装进 SVG 的 foreignObject，再绘制到画布。不依赖第三方库，也不发送数据。
const WIDTH = 480;
const SCALE = 2;
const XHTML = 'http://www.w3.org/1999/xhtml';
const USED_RULES = /^(?::root|html\[data-color|\*$|a$)|\.ai-|\.num\b/;

function usedCss() {
  const rules = [];
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (rule.selectorText && USED_RULES.test(rule.selectorText)) rules.push(rule.cssText);
    }
  }
  // 图片里的根元素是 svg，涨跌配色的选择器要跟着换
  return rules.join('\n').replaceAll('html[data-color', 'svg[data-color');
}

// XML 不接受控制字符和被截断的半个表情符号，模型文本里可能出现
const cleanXml = (s) => s.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');

export async function renderShot(title, content, footer) {
  const box = document.createElement('div');
  box.className = 'ai-shot';
  box.style.width = WIDTH + 'px';
  const head = document.createElement('h2');
  head.textContent = title;
  const foot = document.createElement('p');
  foot.className = 'ai-foot';
  foot.textContent = footer;
  const body = content.cloneNode(true);
  body.removeAttribute('id');
  box.append(head, body, foot);

  // 放到屏幕外量出完整高度
  const stage = document.createElement('div');
  stage.setAttribute('aria-hidden', 'true');
  stage.inert = true;
  stage.style.cssText = 'position:fixed;left:-10000px;top:0;';
  stage.append(box);
  document.body.append(stage);
  const height = Math.ceil(box.getBoundingClientRect().height);
  // 高度取整后补满，避免最后一行像素透明
  box.style.boxSizing = 'border-box';
  box.style.height = height + 'px';
  const markup = new XMLSerializer().serializeToString(box);
  stage.remove();

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" data-color="' + document.documentElement.dataset.color + '" width="' + WIDTH * SCALE +
    '" height="' + height * SCALE + '" viewBox="0 0 ' + WIDTH + ' ' + height + '"><style><![CDATA[' + usedCss() + ']]></style>' +
    '<foreignObject width="' + WIDTH + '" height="' + height + '"><div xmlns="' + XHTML + '">' + markup + '</div></foreignObject></svg>';
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(cleanXml(svg));
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * SCALE;
  canvas.height = height * SCALE;
  canvas.getContext('2d').drawImage(img, 0, 0);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('浏览器没有生成图片');
  return blob;
}

// 剪贴板写入必须紧跟点击，图片以 Promise 形式传入，由浏览器等待生成完成。
export function copyShot(blob) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    return Promise.reject(new Error('当前页面不能写入剪贴板，请从 http://127.0.0.1 打开，或改用「下载图片」'));
  }
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

export function downloadShot(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
