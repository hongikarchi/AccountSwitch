# Windows PowerShell 5.1. GetActiveObject never launches the application.
param(
    [ValidateSet('ping','open','count','blocks','xrefs','variable')]
    [string]$Command = 'ping',
    [string]$Value
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Add-EntityCount($Table, $Key) {
    if ($Key) { $Table[$Key]++ }
}

try {
    try { $app = [Runtime.InteropServices.Marshal]::GetActiveObject('ZWCAD.Application') }
    catch { throw 'Open ZWCAD Professional first, at the same privilege level.' }
    if ($Command -eq 'open') {
        $file = Get-Item -LiteralPath $Value
        if ($file.Extension -ne '.dwg') { throw 'Expected a DWG file.' }
        foreach ($existing in $app.Documents) {
            if ($existing.FullName -eq $file.FullName) { throw 'Drawing already open.' }
        }
        $doc = $app.Documents.Open($file.FullName, $true)
        if (!$doc.ReadOnly) { throw 'ZWCAD did not confirm read-only mode.' }
    } else {
        $doc = $app.ActiveDocument
    }
    if (!$doc) { throw 'Open a drawing first.' }
    $reply = @{ ok = $true; version = $app.Version; document = $doc.FullName; readOnly = $doc.ReadOnly }
    switch ($Command) {
        'variable' {
            if (!$Value) { throw 'Expected a variable name.' }
            $reply.value = $doc.GetVariable($Value)
        }
        'count' {
            $counts = @{ type = @{}; block = @{}; layer = @{}; textStyle = @{} }
            foreach ($entity in $doc.ModelSpace) {
                $type = $entity.ObjectName
                Add-EntityCount $counts.type $type
                Add-EntityCount $counts.layer $entity.Layer
                if ($type -match '(BlockReference|MInsertBlock)$') {
                    Add-EntityCount $counts.block $entity.Name
                }
                if ($type -match '(Text|AttributeDefinition|Attribute)$') {
                    Add-EntityCount $counts.textStyle $entity.StyleName
                }
            }
            $reply.counts = $counts
        }
        { $_ -in 'blocks','xrefs' } {
            $reply.blocks = @(foreach ($block in $doc.Blocks) {
                if ($block.IsLayout -or ($Command -eq 'xrefs' -and !$block.IsXRef)) { continue }
                $item = @{ name = $block.Name; xref = $block.IsXRef }
                if ($block.IsXRef) { $item.path = $block.Path }
                $item
            })
        }
    }
    $reply | ConvertTo-Json -Depth 5 -Compress
} catch {
    @{ok = $false; error = $_.Exception.Message} | ConvertTo-Json -Compress
    exit 1
}
