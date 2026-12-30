// Vite's ?raw import: the file's text.
declare module '*.mjs?raw' {
  const source: string
  export default source
}
