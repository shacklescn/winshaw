export interface SavedSSHKey {
  id: string;
  name: string;
  algorithm: string;
  fingerprint: string;
  encrypted: boolean;
  hasSavedPassphrase: boolean;
  createdAt: number;
}

export interface ImportSSHKey {
  name: string;
  source: { kind: 'file'; path: string } | { kind: 'text'; text: string };
  passphrase?: string;
  rememberPassphrase?: boolean;
}
