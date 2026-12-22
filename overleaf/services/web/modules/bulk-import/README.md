# Bulk Import Module (`bulk-import`)

Upload several project ZIPs at once, such as projects exported from Overleaf. Each ZIP becomes a project with its compiler and main document detected, and gets a test compile.

## Upstream CE comparison

Upstream Overleaf CE imports one ZIP at a time and always starts with the default compiler.

## Activation

Off by default. Set in `variable.env`:

```env
BULK_IMPORT_ENABLED=true
```

## Access

Every signed-in user. A site admin can switch it off for one account in **Manage users → Features**; that account keeps the normal single ZIP upload.

## How it works

**New project → Existing project (.zip)** accepts up to 50 ZIPs of at most the normal upload size. They are imported and compiled one at a time. A ZIP added on its own opens directly. Closing the window stops what has not been imported or compiled yet.

Overleaf exports do not contain the compiler setting, so it is inferred, in this order:

1. a `% !TeX program = ...` comment in the main document
2. `$pdf_mode` or `$pdflatex` in `latexmkrc`
3. packages and classes that need one engine, such as `fontspec`, `ctexart`, `luacode` or `pstricks`

Otherwise the default compiler is kept. Nothing is fetched from overleaf.com, and no Overleaf login or cookie is asked for. A ZIP that contains other project ZIPs is not unpacked: add those ZIPs themselves.

## Routes

| Route                                 | Purpose                                          |
| :------------------------------------ | :----------------------------------------------- |
| `GET /project/new/bulk-import/access` | `{ allowed }` for the signed-in user             |
| `POST /project/new/bulk-import`       | One ZIP. `403 disabled_by_admin` without access  |

Test compiles use the regular compile route. The module adds no collections.
