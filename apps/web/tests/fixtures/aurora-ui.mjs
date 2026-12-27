/** Open the real contextual controls before interacting; no test-only state. */
export async function workspaceAction(page,name){
  const trigger=page.getByRole('button',{name:'Workspace options',exact:true});
  if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
  await page.getByRole('group',{name:'Workspace options'}).getByRole('button',{name,exact:true}).click();
}
export async function expandComposer(page){
  if(await page.getByRole('textbox',{name:'Direction for Merlin'}).isVisible())return;
  await page.getByRole('button',{name:'Open Merlin controls',exact:true}).click();
  await page.getByRole('textbox',{name:'Direction for Merlin'}).waitFor();
}
export async function sessionCoordinates(panel){
  const details=panel.locator('details.managed-details').filter({hasText:'Session coordinates'});
  await details.waitFor();if(await details.getAttribute('open')===null)await details.locator('summary').click();
  await panel.getByTestId('managed-session').waitFor();
}
export async function reviewCoordinates(review){
  for(const summary of ['Original admission coordinates','Exact operation coordinates']){
    const target=review.locator('summary').filter({hasText:summary});
    if(await target.count()&&await target.locator('..').getAttribute('open')===null)await target.click();
  }
}
