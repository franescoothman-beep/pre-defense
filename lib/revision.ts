import { q } from './db';

export function duplicateRevision(previous: string, hash: unknown, docId?: string) {
  const row = q.get(
    'select d.id, d.content_hash from sessions s join documents d on d.id = s.doc_id where s.id = ?',
    previous,
  );
  if (row && (row.id === docId || (hash && row.content_hash === hash))) {
    return Response.json({
      ok: false, code: 'E_IDENTICAL_REVISION',
      message: '文件与上一场完全相同。请上传修改后的文件，或回到上一场报告练习原稿。',
    }, { status: 409 });
  }
}
