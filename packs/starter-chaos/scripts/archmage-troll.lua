function on_active(ctx, self, target)
  if not target then return end
  local killed = ctx:damage(target, 3)
  ctx:emit_vfx("lightning", { targetId = target.instanceId })
  if killed then
    ctx:draw(self.owner, 1)
  end
end
