using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ApplicationModels;

namespace Makhazin.Api;

/// <summary>
/// Documents the real status of actions that return a bare <see cref="IActionResult"/>: 204 No Content,
/// or a file (PDF, Excel, image) for the download actions, so the OpenAPI document matches the API.
/// </summary>
internal sealed class NoContentConvention : IActionModelConvention
{
    private static readonly HashSet<string> FileActions =
    [
        "Logo", "Print", "Export", "Template", "Errors", "Download", "Pdf",
    ];

    public void Apply(ActionModel action)
    {
        var returnType = action.ActionMethod.ReturnType;
        var bare = returnType == typeof(IActionResult) || returnType == typeof(Task<IActionResult>);
        if (!bare || action.Filters.OfType<ProducesResponseTypeAttribute>().Any())
        {
            return;
        }

        action.Filters.Add(FileActions.Contains(action.ActionName)
            ? new ProducesResponseTypeAttribute(typeof(Stream), StatusCodes.Status200OK, "application/octet-stream")
            : new ProducesResponseTypeAttribute(StatusCodes.Status204NoContent));
    }
}
