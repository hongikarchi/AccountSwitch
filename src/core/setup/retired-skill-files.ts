// Cleanup for versions before 0.3.31, shipped in v0.3.31 on 2026-12-14; remove after 2027-06-14 (PLAN 4).
// SPEC 3.11, old files of ours: files that left the shipped skills up to 0.3.30, by skill and path,
// with the SHA-256 of every version ever on main (`npm run dev:ai-sync` also wrote those between
// releases). Made from `git ls-tree -r` of every commit that changed the skills, without the paths
// 0.3.30 still has. Closed: later versions know such a file from the folder's own manifest.
export const RETIRED_SKILL_FILES: Record<string, Record<string, string[]>> = {
  'figma-to-html': {
    'examples/live-screen/variables_dark.json': [
      '1d7f2c424179ed3d230a1edfc9f504f263b172e845413d39bdc78a362a6f300c',
    ],
    'scripts/js/export_svg.js': [
      'f7bbddc7d5e49840aca043df0d3d6e0d64cf0387f44a1d36cdbfbaae1d177140',
    ],
    'scripts/js/heavy_copy.js': [
      'c5cdbee1123a6dd8569df6d665801545582a613490d1dcd74a47115b7cab79bd',
    ],
    'scripts/js/heavy_drop.js': [
      '68a5556fbfb3a3c1521c918b950b448f5df94d0c4f173a61d35fa51ba781b9c4',
    ],
    'scripts/js/probe.js': [
      'd09d0620a2e6b52c49aa7826c120bd0eb3bc77152458c132997c0acb033a0bd9',
      '9fd09b9c4005d2909464e4b2d322d89161f07a50606d76173032e3d462fda15b',
    ],
    'scripts/js/read_page.js': [
      '638e2e3673435318c55ee9c80c62cb923d2957b0256a1e39aef56981bed82033',
      'bbf00889d3e6e79e290b74f8ace56f16964fd27d97a73608c03a5ca58c0cf103',
    ],
    'scripts/js/shot_frame.js': [
      '4c4c57f4a94be35df0c53d8c67bc3cb16570972145eb38bc512ed311d085ac69',
    ],
    'scripts/tests/fake_figma.mjs': [
      'a7d397105c502263722e29ce40a05a3904b72d629947808b65e9882be2825d9f',
    ],
  },
  'figma-to-pdf': {
    'scripts/list_frames.js': ['501d3aa2d614cb73f4d69846b7232feaa0501182f6869ad438d599638dd1b549'],
  },
  'html-to-figma': {
    'scripts/tests/fake_figma.mjs': [
      'f641cb5bdd3901fa0ecbbb5281530e211eed11aff169206dae7af183c4751e5c',
      '939045a4e66e5470850007489b7c4d1545f3aad1c3ba2200d5205310b88e1522',
      '24ba91b4393d62f5ff916f042d3411321ea2e8cfd28d6f1fb6c7f2b8cb199d36',
      '0209cc9ef21354cb9eedd765e612237f5d936241f4d95e7081970d5c72137eef',
    ],
  },
  'law-db': {
    'scripts/lib/probe.ts': ['a6c62d77831087894c7695f81b5e04bb6cf9b31214445bc3d87ae92f22fbc7a0'],
  },
  'print-check': {
    'scripts/tests/fixtures/figma_planted.json': [
      'cb38afe6ef26aa8de6d4cc937ee5e02db9651df8ed81b6d50307a0cc72af4cc1',
    ],
  },
  'prompt-in-figma': {
    'scripts/answer_note.js': ['8fe93adcb0ce53cdb90a71cdc53b46d23442c10c899dcf55f3441c2f7434a745'],
    'scripts/read_notes.js': ['65bb4a29d6b6f6a99be03182f58777c0fed710a9bd4bd076debd6d749800d934'],
    'scripts/zoom_check.js': ['7c462f134f44566b71d51199e44d0d31ddc3e439d9427b4b54b396f749b63f88'],
  },
  'slack-in-project': {
    'references/board.md': ['171f36a3be8a5aa88a79c0a5221a7fc6944992d2ce1cea4d724b1c5b0b29dc8f'],
  },
  'talk-to-figma': {
    'scripts/place_notes.js': ['9861e2fe2a21e13b7fad38f2211d14e18a83d0102b84167fd009cb7666dabcf0'],
  },
};
