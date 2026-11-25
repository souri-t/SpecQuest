import mammoth from 'mammoth';

try {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const result = await mammoth.extractRawText({ buffer: Buffer.concat(chunks) });
  process.stdout.write(result.value);
} catch {
  process.exitCode = 1;
}
