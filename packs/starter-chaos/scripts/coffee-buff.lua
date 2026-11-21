function on_play(ctx, self, target)
  if not target then return end
  ctx:boost(target, 4)
  ctx:add_status(target, "vitality", 2)
  ctx:emit_vfx("boost_spark", { targetId = target.instanceId })
end
