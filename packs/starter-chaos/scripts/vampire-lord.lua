function on_play(ctx, self, target)
  if not target then return end
  ctx:add_status(target, "bleeding", 3)
  ctx:emit_vfx("bleed_drop", { targetId = target.instanceId })
end
