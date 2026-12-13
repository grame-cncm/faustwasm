// import * as faustwasm from "./exports";
// export default faustwasm;
// Bug with dts-bundle-generator

export * from './exports';
// Here only: the bundled variants export their own, whose files default to
// the binaries they embed
export { default as instantiateFaustModule } from './loadFaustModule';
