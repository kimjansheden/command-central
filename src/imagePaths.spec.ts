import { expect, it } from 'vitest';
import { imagePaths } from '../shared/imagePaths';

it('finds the attached file in a delivered reply', () => {
  const text = [
    'Från Synthetic sender',
    '',
    'Bifogade filer, sparade på datorn:',
    '- C:\\data\\attachments\\synthetic-id\\Synthetic_picture.png (320 kB)',
  ].join('\n');
  expect(imagePaths(text)).toEqual([
    'C:\\data\\attachments\\synthetic-id\\Synthetic_picture.png',
  ]);
});

it('keeps spaces in an attached file name', () => {
  const text =
    'Bifogade filer, sparade på datorn:\n- C:\\data\\attachments\\1\\Synthetic picture 1.png (1,5 MB)\n- C:\\data\\attachments\\2\\notes.txt (1 kB)';
  expect(imagePaths(text)).toEqual([
    'C:\\data\\attachments\\1\\Synthetic picture 1.png',
  ]);
});

it('finds Markdown images, code ticks and file links, with spaces where the syntax allows', () => {
  const text = [
    '![shot](C:/Temp/my shot.PNG)',
    'See `D:\\Pictures\\a b.jpg` and file:///E:/x/y%20z.webp.',
    'Bare C:\\Temp\\bare.gif.',
  ].join('\n');
  expect(imagePaths(text)).toEqual([
    'C:\\Temp\\my shot.PNG',
    'D:\\Pictures\\a b.jpg',
    'E:\\x\\y z.webp',
    'C:\\Temp\\bare.gif',
  ]);
});

it('lists a path once and ignores web, relative and non-image paths', () => {
  const text =
    'C:\\a\\one.png again c:\\A\\ONE.png https://example.com/x.png ./rel.png C:\\a\\notes.txt /mnt/c/x.png';
  expect(imagePaths(text)).toEqual(['C:\\a\\one.png']);
});

it('keeps at most eight paths', () => {
  const text = Array.from({ length: 12 }, (_, i) => `C:\\p\\${i}.png`).join(
    ' ',
  );
  expect(imagePaths(text)).toHaveLength(8);
});
