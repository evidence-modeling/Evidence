const extensions = ['md', 'txt', 'docx', 'csv', 'json', 'yaml', 'yml', 'sql'];
export const ingestionFileAccept = extensions
  .map((extension) => `.${extension}`)
  .join(',');

const maxFileBytes = 20_000_000;
const invalidEncoding = '无法读取文本。请将文件另存为 UTF-8 编码后重试。';
class WordBodyTooLarge extends Error {}

const readBytes = (file: File) =>
  new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result !== null && typeof reader.result !== 'string')
        resolve(reader.result);
      else reject(new Error('Missing file bytes'));
    };
    reader.onerror = reader.onabort = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });

async function readWordDocument(bytes: Uint8Array): Promise<string> {
  const { unzipSync } = await import('fflate');
  const documentPath = 'word/document.xml';
  if (bytes.length < 22) throw new Error('无效的 Word 文档。');
  const archive = unzipSync(bytes, {
    filter: (entry) => {
      if (entry.name !== documentPath) return false;
      if (entry.originalSize > maxFileBytes)
        throw new WordBodyTooLarge('Word 正文超过 20 MB，请拆分后重试。');
      return true;
    },
  });
  const document = archive[documentPath];
  if (!document) throw new Error('找不到 Word 正文。');
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(document);
  if (/<!DOCTYPE/i.test(xml))
    throw new Error('不支持带文档类型声明的 Word 正文。');
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  const ns = parsed.documentElement.namespaceURI;
  if (
    parsed.documentElement.localName !== 'document' ||
    (ns !== 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' &&
      ns !== 'http://purl.oclc.org/ooxml/wordprocessingml/main')
  )
    throw new Error('无效的 Word 正文。');
  const body = parsed.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw new Error('找不到 Word 正文。');
  const paragraph = (element: Element) =>
    Array.from(element.getElementsByTagNameNS(ns, '*'), (node) => {
      if (node.localName === 't') return node.textContent;
      if (node.localName === 'tab') return '\t';
      if (node.localName === 'br' || node.localName === 'cr') return '\n';
      return '';
    }).join('');
  const readBlock = (element: Element): string => {
    if (element.namespaceURI !== ns) return '';
    if (element.localName === 'p') return paragraph(element);
    if (element.localName === 'tr')
      return Array.from(element.children, readBlock).filter(Boolean).join('\t');
    return Array.from(element.children, readBlock).join('\n');
  };
  return readBlock(body);
}

export const readIngestionFile = async (files: readonly File[]) => {
  const [file, ...rest] = files;
  if (!file || rest.length) throw new Error('每次请选择一个文件。');
  const extension = /\.([^.]+)$/.exec(file.name.toLowerCase())?.[1] ?? '';
  if (!extensions.includes(extension))
    throw new Error(
      `不支持此文件格式。请选择以下格式：${ingestionFileAccept.replaceAll(',', '、')}。`,
    );
  if (file.size > maxFileBytes)
    throw new Error('文件超过 20 MB，请拆分后重试。');

  const bytes = new Uint8Array(
    await readBytes(file).catch(() => {
      throw new Error('无法读取文件。请重新选择文件或直接粘贴原文。');
    }),
  );
  let content: string;
  try {
    content =
      extension === 'docx'
        ? await readWordDocument(bytes)
        : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof WordBodyTooLarge) throw error;
    throw new Error(
      extension === 'docx'
        ? '无法读取 Word 正文。请另存为有效的 .docx 文档或直接粘贴原文。'
        : invalidEncoding,
    );
  }
  if (content.includes('\0')) throw new Error(invalidEncoding);
  if (!content.trim())
    throw new Error('文件没有可读取的文本。请选择其他文件或直接粘贴原文。');

  return { content, name: file.name };
};
