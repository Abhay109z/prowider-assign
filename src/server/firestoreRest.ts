import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const PROJECT_ID = firebaseConfig.projectId;
const DATABASE_ID = firebaseConfig.firestoreDatabaseId;
const BASE_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;
const DOC_PREFIX = `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;

export type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } };

export interface FirestoreDoc {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export function docPath(collection: string, id: string): string {
  return `${DOC_PREFIX}/${collection}/${id}`;
}

export function docUrl(collection: string, id: string): string {
  return `${BASE_URL}/${collection}/${encodeURIComponent(id)}`;
}

export function commitUrl(): string {
  return `${BASE_URL}:commit`;
}

export function getStringField(doc: FirestoreDoc | null, key: string): string {
  const val = doc?.fields?.[key];
  return val && 'stringValue' in val ? val.stringValue : '';
}

export function getIntField(doc: FirestoreDoc | null, key: string): number {
  const val = doc?.fields?.[key];
  if (val && 'integerValue' in val) {
    return Number.parseInt(val.integerValue, 10);
  }
  return 0;
}

export function getBoolField(doc: FirestoreDoc | null, key: string): boolean {
  const val = doc?.fields?.[key];
  return val && 'booleanValue' in val ? val.booleanValue : false;
}

export async function getFirestoreDoc(
  collection: string,
  id: string,
  idToken: string
): Promise<FirestoreDoc | null> {
  const res = await fetch(docUrl(collection, id), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (res.status === 404) {
    return null;
  }

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore read failed (${res.status}): ${body}`);
  }

  return (await res.json()) as FirestoreDoc;
}

export interface CommitWrite {
  update?: {
    name: string;
    fields: Record<string, FirestoreValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  currentDocument?: {
    exists?: boolean;
    updateTime?: string;
  };
  updateTransforms?: Array<{
    fieldPath: string;
    setToServerValue: 'REQUEST_TIME';
  }>;
}

export interface CommitResult {
  ok: boolean;
  status: number;
  alreadyExists?: boolean;
  failedPrecondition?: boolean;
  errorText?: string;
}

export async function commitFirestoreWrites(
  writes: CommitWrite[],
  idToken: string
): Promise<CommitResult> {
  const res = await fetch(commitUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });

  if (res.ok) {
    return { ok: true, status: res.status };
  }

  const errorText = await res.text();
  const upper = errorText.toUpperCase();
  const alreadyExists = res.status === 409 || upper.includes('ALREADY_EXISTS');
  const failedPrecondition =
    res.status === 400 || upper.includes('FAILED_PRECONDITION');

  return {
    ok: false,
    status: res.status,
    alreadyExists,
    failedPrecondition,
    errorText,
  };
}
