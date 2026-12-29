// The Attach window a file's note fields open, fetched after the first screen (App.tsx, `SOON`). Apart from what hands the
// fields their attachments (`noteAttachRegistry.tsx`): the app names this one to ask for it ahead, and that comes later.
import { later, nothing } from "../../kit/later";

export const NoteRefPicker = later(() => import("../../attach/RefPicker"), "RefPicker", nothing);
