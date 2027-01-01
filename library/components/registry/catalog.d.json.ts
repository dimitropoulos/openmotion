// The type of `catalog.json`. Without this file, the compiler makes a type out of all 750 kB of its content.
import type { RegistryItem } from '@hyperframes/core/registry';

declare const catalog: {
  revision: string;
  items: (RegistryItem & { opaqueSourceSha256?: string })[];
};
export = catalog;
