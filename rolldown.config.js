export default {
  input: 'src/bin.mts',
  platform: 'node',
  output: [
    {
      file: `dist/esm/bin.min.js`,
      format: 'esm',
      exports: 'none',
      minify: true,
      sourcemap: true,
    },
  ],
}
