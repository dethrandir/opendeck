function on_turn_end(ctx, self)
  local neighbors = ctx:neighbors(self)
  if #neighbors > 0 then
    ctx:boost(self, #neighbors)
    ctx:emit_vfx("boost_spark", { targetId = self.instanceId })
  end
end
