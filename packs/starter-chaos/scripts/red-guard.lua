function on_play(ctx, self)
  local others = ctx:count_units({
    side = self.owner,
    tag = "historical",
    exclude_self = true
  })
  if others >= 1 then
    ctx:boost(self, 2)
  end
end
