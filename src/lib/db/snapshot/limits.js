import { DEFAULT_MAX_KEPT_BYTES } from "@/shared/utils/snapshotJsonSplitter.js";

// Largest single section row (serialized) a snapshot may carry. Shared by the
// export writer (EXPORT_ROW_TOO_LARGE) and the stream importer (splitter
// element cap) so every file this build writes can be read back. Matches what
// the whole-document import accepted before (64 MiB).
export const MAX_SNAPSHOT_ROW_BYTES = DEFAULT_MAX_KEPT_BYTES;

// The stream importer's cap on everything it keeps in memory: every top-level
// key name plus every value that is not a streamed section array. The export
// writer checks a head against it so an export the importer would refuse
// fails at export time instead.
export const MAX_SNAPSHOT_HEAD_BYTES = DEFAULT_MAX_KEPT_BYTES;
