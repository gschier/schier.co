// Posts and projects are written in one editor and kept by one media tray;
// whose an id is says which is meant.

/// Whether [id] is a project's, prj_..., rather than a post's, pst_....
export const isProjectId = (id: string) => id.startsWith('prj_')

/// What the editor is opened with for a new project, in place of an id.
export const NEW_PROJECT = 'prj_new'
