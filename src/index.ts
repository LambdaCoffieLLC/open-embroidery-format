/**
 * @threadready/oef — reference implementation of the Open Embroidery Format.
 *
 * Licensed under the Apache License, Version 2.0 (see ../LICENSE). The
 * specification in ../spec is licensed under CC BY 4.0.
 */

export * from './types.js';
export { canonicalJson } from './jcs.js';
export { sha256, sha256Hex } from './sha256.js';
export { utf8Decode, utf8Encode } from './utf8.js';
export {
    DIGEST_EXCLUDED_MEMBERS,
    designDigest,
    digestBytes,
    digestJson,
    glyphDigest,
    isCacheCurrent,
    objectDigest,
    objectDigestForm,
    stripNullMembers,
} from './digest.js';
export { DEFAULT_DEFLATE_LEVEL, crc32, deflateRaw, type DeflateOptions } from './deflate.js';
export { inflateRaw } from './inflate.js';
export {
    DEFAULT_ZIP_LIMITS,
    ZipError,
    ZipReader,
    dosDateTime,
    readZip,
    writeZip,
    zipNameProblem,
    type ZipCompression,
    type ZipEntryInfo,
    type ZipReadOptions,
    type ZipWriteEntry,
    type ZipWriteOptions,
} from './zip.js';
export {
    OefPathError,
    formatPathData,
    isStrictPathData,
    normalizeSvgPathData,
    parsePathData,
    parseSvgPathData,
    type FormatPathOptions,
    type NormalizePathOptions,
    type OefPathCommand,
} from './path-data.js';
export {
    IDENTITY_TRANSFORM,
    applyTransform,
    composeTransforms,
    concatPrograms,
    countOps,
    countPenetrations,
    iterateProgram,
    programBounds,
    splitProgramByColor,
    transformProgram,
    type OefColorBlock,
    type OefNeedlePoint,
} from './stitch-program.js';
export {
    DEFAULT_PACK_MIN_POINTS,
    PACKED_STITCHES_MEDIA_TYPE,
    PACKED_STITCHES_PATH,
    PACKED_STITCHES_ROLE,
    PACKED_TAGS,
    decodePackedOps,
    encodePackedOps,
    forEachStitchProgram,
    mapStitchPrograms,
    packDocument,
    packedOpsProblem,
    zigzagDecode,
    zigzagEncode,
    type PackDocumentOptions,
    type PackedDocument,
    type StitchProgramVisitor,
} from './packed.js';
export {
    collectExtensionsUsed,
    isValidNamespace,
    namespaceFromPath,
    requiredExtensions,
    unsupportedRequiredExtensions,
} from './extensions.js';
export { assertDocumentShape, stitchProgramProblem } from './shape.js';
export {
    OEF_LIBRARY_GENERATOR,
    OefError,
    OefValidationError,
    createDesignPackage,
    createFontPackage,
    isPrecompressedMediaType,
    parseOefVersion,
    readOefDesign,
    readOefFont,
    readOefPackage,
    refreshManifest,
    sniffOefType,
    writeOefPackage,
    type OefPackageInit,
    type ReadOefOptions,
    type WriteOefOptions,
} from './package.js';
export {
    hasErrors,
    validateDesignDocument,
    validateFontDocument,
    validateManifest,
    validateMetadata,
    validatePackage,
    type OefIssue,
    type OefIssueSeverity,
} from './validate.js';

export { setOefCore } from './backend.js';
export type { OefCore } from './backend.js';
