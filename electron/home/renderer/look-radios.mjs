// A fresh set of buttons each time either picker redraws. Focus the destination
// before selecting it so a synchronous redraw can restore focus by look.
export function wireLookRadios(group) {
  const buttons = [...group.querySelectorAll('[role="radio"]')];
  const checked = buttons.find(b => b.getAttribute("aria-checked") === "true") || buttons[0];
  buttons.forEach((button, index) => {
    button.tabIndex = button === checked ? 0 : -1;
    button.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      let next;
      switch (event.key) {
        case "ArrowLeft": case "ArrowUp": next = (index + buttons.length - 1) % buttons.length; break;
        case "ArrowRight": case "ArrowDown": next = (index + 1) % buttons.length; break;
        case "Home": next = 0; break;
        case "End": next = buttons.length - 1; break;
        default: return;
      }
      event.preventDefault();
      buttons[next].focus();
      buttons[next].click();
    });
  });
}
