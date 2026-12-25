import readWorkbook from 'read-excel-file/node';
import mammoth from 'mammoth';

try {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  if (process.argv[2] === 'xlsx') {
    const sheets = await readWorkbook(buffer);
    for (const { sheet, data } of sheets) {
      for (const [i, row] of data.entries()) {
        if (row.some(v => v != null && String(v).trim())) {
          process.stdout.write(JSON.stringify([sheet, i + 1, ...row]) + '\n');
        }
      }
    }
  } else {
    const result = await mammoth.extractRawText({ buffer });
    process.stdout.write(result.value);
  }
} catch {
  process.exitCode = 1;
}
